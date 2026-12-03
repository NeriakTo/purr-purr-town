// prepare 回傳 payload，以及選用的 expect、classId、targets、expectTarget。
// 目標欄位以 prepare 自有的鍵為準，缺少的鍵才取 describeTargets 的結果。
// 建立時以 scope.classId 為準，其他班級會被拒絕。只有 assignsClassId 能指定新班。
// describeTargets 在建立時收到定案的班級編號，和讀取已保存操作時一致。
// 批次共用本機交易，多筆共用歸組編號並取得連續序號。送出端另按請求上限分批，伺服器逐筆定案。

import { splitSubmitBatches } from '../net/batches.js'
import { withScopeLogin } from '../session/login-identity.js'
import {
  createOperations, createOperationsInTransaction, requireCreatedOrPendingClass, runStorageTransaction,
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
    scope: withScopeLogin({ accountId: scope.accountId, classId,
      clearGeneration: definition.assignsClassId ? 0 : scope.clearGeneration }, scope.login),
    queueInput: {
      type,
      payload,
      expect,
      ...(prepared.classStatusRevision !== undefined && { classStatusRevision: prepared.classStatusRevision }),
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
    await requireCreatedOrPendingClass(tx, scope)
    return check()
  })
}

function storageErrorResult(error) {
  if (error instanceof StorageError || error instanceof DOMException) {
    return { kind: 'storage_error', code: error.code, error }
  }
  throw error
}

async function createWithTransaction(db, scope, queueInput, definition, options, prepareFollowUp) {
  const stores = [...new Set([...CREATE_STORES, ...(definition.createStores ?? []), ...(options.extraStores ?? [])])]
  return runStorageTransaction(db, stores, 'readwrite', async tx => {
    if (definition.requiresConnection || definition.checkInTransaction || options.checkCreateInTransaction) {
      const problem = await checkClassInTransaction(tx, scope, () => {
        if (definition.requiresConnection) {
          try {
            if (options.isConnectionReady?.() !== true) return { kind: 'connection_required' }
          } catch (error) {
            return { kind: 'connection_check_failed', error }
          }
        }
        return definition.checkInTransaction?.(tx, scope, queueInput.payload, undefined, options)
      })
      if (problem) return problem
      const callerProblem = await options.checkCreateInTransaction?.(tx, scope, queueInput.payload)
      if (callerProblem) return callerProblem
    }
    const inputs = [queueInput]
    if (prepareFollowUp) {
      const followUp = await prepareFollowUp(tx, scope)
      if (followUp.problem) return followUp.problem
      inputs.push(followUp.queueInput)
    }
    const operations = await createOperationsInTransaction(tx, scope, inputs, options)
    const [operation] = operations
    await definition.afterSaveInTransaction?.(tx, scope, operation, options)
    await options.afterCreateInTransaction?.(tx, scope, operations)
    return { kind: 'created', operation, ...(prepareFollowUp && { operations }) }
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

    const prepareFollowUp = options.followUpInTransaction && (async (tx, txScope) => {
      const { type: nextType, input: nextInput } = await options.followUpInTransaction(tx, txScope, queueInput.payload)
      const next = index.get(nextType)
      if (!next || next.requiresConnection || next.afterSaveInTransaction || next.createStores?.length) {
        return { problem: { kind: 'unsupported_in_batch', type: nextType, index: 1 } }
      }
      const followUp = await prepareResult(next, nextInput, txScope, options)
      if (followUp.problem) return followUp
      if (followUp.scope.classId !== txScope.classId) return { problem: { kind: 'mixed_class', index: 1 } }
      const { blocked } = splitSubmitBatches({ classId: txScope.classId,
        operations: [queueInput, followUp.queueInput].map((item, index) => ({
          ...item, v: 1, op_id: SIZE_PROBE_ID, client_seq: index + 1, batch_id: SIZE_PROBE_ID,
        })),
      })
      if (blocked) return { problem: { kind: blocked.reason, index: blocked.clientSeq - 1 } }
      const problem = await checkClassInTransaction(tx, txScope, () =>
        next.checkInTransaction?.(tx, txScope, followUp.queueInput.payload, [queueInput], options))
      return problem ? { problem } : followUp
    })

    try {
      if (definition.requiresConnection || definition.checkInTransaction || definition.afterSaveInTransaction ||
          options.checkCreateInTransaction || options.afterCreateInTransaction || prepareFollowUp) {
        return await createWithTransaction(db, prepared.scope, queueInput, definition, options, prepareFollowUp)
      }
      const [operation] = await createOperations(db, prepared.scope, [queueInput], options)
      return { kind: 'created', operation }
    } catch (error) {
      return storageErrorResult(error)
    }
  }
}

const invalidItems = { kind: 'invalid_input', field: 'items', message: '須提供非空的操作項目陣列' }
const isBatchItem = item => item !== null && typeof item === 'object' && !Array.isArray(item) &&
  typeof item.type === 'string' && Object.hasOwn(item, 'input')

export function buildCreateOperationBatch(definitions) {
  const definitionsByType = indexDefinitions(definitions)
  return async (db, scope, items, options = {}) => {
    if (!Array.isArray(items) || items.length === 0) return { ...invalidItems }

    let batchScope
    const preparedItems = []
    for (const [index, item] of items.entries()) {
      if (!isBatchItem(item)) return { ...invalidItems, index }
      const { type, input } = item
      const definition = definitionsByType.get(type)
      if (!definition) return { kind: 'unknown_type', type, index }
      if (definition.requiresConnection || definition.afterSaveInTransaction) {
        return { kind: 'unsupported_in_batch', type, index }
      }
      const prepared = await prepareResult(definition, input, scope, options)
      if (prepared.problem) return { ...prepared.problem, index }
      batchScope ??= prepared.scope
      if (prepared.scope.classId !== batchScope.classId) return { kind: 'mixed_class', index }
      preparedItems.push({ definition, queueInput: prepared.queueInput })
    }

    const inputs = preparedItems.map(({ queueInput }) => queueInput)
    const { blocked } = splitSubmitBatches({
      classId: batchScope.classId,
      operations: inputs.map((input, index) => ({
        ...input, v: 1, op_id: SIZE_PROBE_ID, client_seq: index + 1,
        batch_id: inputs.length > 1 ? SIZE_PROBE_ID : null,
      })),
    })
    if (blocked) return { kind: blocked.reason, index: blocked.clientSeq - 1 }

    let checkProblem
    let itemIndex
    try {
      const stores = [...CREATE_STORES, ...(options.extraStores ?? [])]
      return await runStorageTransaction(db, stores, 'readwrite', async tx => {
        await checkClassInTransaction(tx, batchScope, async () => {
          for (const [index, { definition, queueInput }] of preparedItems.entries()) {
            if (!definition.checkInTransaction) continue
            itemIndex = index
            const problem = await definition.checkInTransaction(tx, batchScope, queueInput.payload, inputs.slice(0, index))
            if (problem) {
              checkProblem = { ...problem, index }
              throw checkProblem
            }
          }
        })
        itemIndex = undefined
        let writesStarted = 0
        const { randomUUID } = options
        const operations = await createOperationsInTransaction(tx, batchScope, inputs, {
          ...options,
          randomUUID: () => {
            itemIndex = writesStarted++
            return randomUUID()
          },
        })
        itemIndex = undefined
        // 掛鉤只能接續同一個交易的 IndexedDB 請求，等待其他工作會讓交易提前完成。
        await options.afterCreateInTransaction?.(tx, batchScope, operations)
        return { kind: 'created', operations, batchId: operations[0].batch_id }
      })
    } catch (error) {
      if (error === checkProblem && checkProblem !== undefined) return checkProblem
      const result = storageErrorResult(error)
      return itemIndex === undefined ? result : { ...result, index: itemIndex }
    }
  }
}
