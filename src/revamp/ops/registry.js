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
  const { classId = scope.classId, ...prepared } = definition.prepare(input, options)
  requireId(classId, 'classId')
  const { payload } = prepared
  const { expectTarget, targets } = await definition.describeTargets({ type: definition.type, payload })
  return {
    scope: { accountId: scope.accountId, classId },
    queueInput: { type: definition.type, expectTarget, targets, ...prepared },
  }
}

async function createWithTransaction(db, scope, queueInput, definition, options) {
  return runStorageTransaction(db, CREATE_STORES, 'readwrite', async tx => {
    if (definition.requiresConnection || definition.checkInTransaction) {
      const problem = await writeClassDataInTransaction(tx, scope, async () => {
        if ((await getClassStateInTransaction(tx, scope)).notCreated) {
          throw new StorageError('CLASS_NOT_CREATED', '這個班沒有建成')
        }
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

    let prepared
    try {
      prepared = await prepareInput(definition, input, scope, options)
    } catch (error) {
      if (error instanceof InvalidOperationInput) {
        return { kind: 'invalid_input', field: error.field, message: error.message }
      }
      throw error
    }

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
      if (error instanceof StorageError || error instanceof DOMException) {
        return { kind: 'storage_error', code: error.code, error }
      }
      throw error
    }
  }
}
