// prepare 回傳 payload，以及選用的 expect、classId、targets、expectTarget。
// 目標欄位以 prepare 自有的鍵為準，缺少的鍵才取 describeTargets 的結果。
// 建立時以 scope.classId 為準，其他班級會被拒絕。只有 assignsClassId 能指定新班。
// describeTargets 在建立時收到定案的班級編號，和讀取已保存操作時一致。
// 批次共用本機交易，多筆共用歸組編號並取得連續序號。送出端另按請求上限分批，伺服器逐筆定案。

import { splitSubmitBatches } from '../net/batches.js'
import {
  createOperations, createOperationsInTransaction, getClassStateInTransaction, runStorageTransaction,
  StorageError, writeClassDataInTransaction,
} from '../storage/queue-storage.js'
import { InvalidOperationInput, requireId } from './validation.js'

const CREATE_STORES = ['localLogin', 'classState', 'queueCounters', 'queuedOps', 'queuedTargets', 'confirmedRows']
const SIZE_PROBE_ID = '00000000-0000-4000-8000-000000000000'

export const noTargets = () => ({ targets: [] })

function indexDefinitions(definitions) {
  const index = new Map()
  for (const definition of definitions) {
    if (index.has(definition.type)) throw new TypeError('操作種類重複：' + definition.type)
    index.set(definition.type, definition)
  }
  return index
}

export function buildProjectors(definitions) {
  return Object.fromEntries([...indexDefinitions(definitions)].map(([type, definition]) => [type, definition.project]))
}

export function buildDescribeTargets(definitions) {
  const index = indexDefinitions(definitions)
  return operation => (index.get(operation.type)?.describeTargets ?? noTargets)(operation)
}

async function prepareInput(definition, input, scope, options) {
  requireId(scope?.accountId, 'accountId')
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new InvalidOperationInput('input', '操作輸入須為物件')
  }
  if (typeof options.randomUUID !== 'function' || typeof options.now !== 'function') {
    throw new InvalidOperationInput('options', '須提供編號產生函式及時鐘')
  }
  const prepared = definition.prepare(input, options)
  const { classId = scope.classId, payload, expect } = prepared
  if (definition.assignsClassId !== true && classId !== scope.classId) {
    return { problem: { kind: 'class_mismatch' } }
  }
  requireId(classId, 'classId')
  const { type } = definition
  const described = await definition.describeTargets({ type, payload, classId })
  return {
    scope: { accountId: scope.accountId, classId },
    queueInput: {
      type,
      payload,
      expect,
      expectTarget: Object.hasOwn(prepared, 'expectTarget') ? prepared.expectTarget : described.expectTarget,
      targets: Object.hasOwn(prepared, 'targets') ? prepared.targets : described.targets,
    },
  }
}

async function prepareResult(definition, input, scope, options) {
  try {
    return await prepareInput(definition, input, scope, options)
  } catch (error) {
    if (error instanceof InvalidOperationInput) {
      return { problem: { kind: 'invalid_input', field: error.field, message: error.message } }
    }
    throw error
  }
}

function checkClassInTransaction(tx, scope, check) {
  return writeClassDataInTransaction(tx, scope, async () => {
    if ((await getClassStateInTransaction(tx, scope)).notCreated) {
      throw new StorageError('CLASS_NOT_CREATED', '這個班沒有建成')
    }
    return check()
  })
}

function storageErrorResult(error) {
  if (error instanceof StorageError || error instanceof DOMException) {
    return { kind: 'storage_error', code: error.code, error }
  }
  throw error
}

async function createWithTransaction(db, scope, queueInput, definition, options) {
  return runStorageTransaction(db, CREATE_STORES, 'readwrite', async tx => {
    if (definition.requiresConnection || definition.checkInTransaction) {
      const problem = await checkClassInTransaction(tx, scope, () => {
        if (definition.requiresConnection) {
          try {
            if (options.isConnectionReady?.() !== true) return { kind: 'connection_required' }
          } catch (error) {
            return { kind: 'connection_check_failed', error }
          }
        }
        return definition.checkInTransaction?.(tx, scope, queueInput.payload)
      })
      if (problem) return problem
    }
    const [operation] = await createOperationsInTransaction(tx, scope, [queueInput], options)
    await definition.afterSaveInTransaction?.(tx, scope, operation)
    return { kind: 'created', operation }
  })
}

export function buildCreateOperation(definitions) {
  const index = indexDefinitions(definitions)
  return async (db, scope, type, input, options = {}) => {
    const definition = index.get(type)
    if (!definition) return { kind: 'unknown_type', type }

    const prepared = await prepareResult(definition, input, scope, options)
    if (prepared.problem) return prepared.problem

    const { queueInput } = prepared
    const { blocked } = splitSubmitBatches({
      classId: prepared.scope.classId,
      operations: [{ ...queueInput, v: 1, op_id: SIZE_PROBE_ID, client_seq: 1 }],
    })
    if (blocked) return { kind: blocked.reason }

    try {
      if (definition.requiresConnection || definition.checkInTransaction || definition.afterSaveInTransaction) {
        return await createWithTransaction(db, prepared.scope, queueInput, definition, options)
      }
      const [operation] = await createOperations(db, prepared.scope, [queueInput], options)
      return { kind: 'created', operation }
    } catch (error) {
      return storageErrorResult(error)
    }
  }
}
