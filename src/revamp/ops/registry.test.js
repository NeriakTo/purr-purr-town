import { afterEach, expect, it, vi } from 'vitest'
import { listOperations, resolveExpect } from '../storage/queue-storage.js'
import * as storage from '../storage/queue-storage.js'
import { setupQueue, scope } from './ledger-test-support.js'
import { buildCreateOperation, createClass, describeTargets } from './index.js'

const queue = setupQueue()
afterEach(() => vi.restoreAllMocks())
const type = 'test.set'
const classTarget = classId => ({ entity: 'class', key: { class_id: classId } })
const preparedTarget = classTarget('測試準備班級')
const describedTarget = classTarget('測試描述班級')
const classInput = { name: '測試新班', teacher_name: '', alias: '', school_year: '115', student_count: 2 }

it('準備階段的目標列及版本目標優先', async () => {
  await queue.seed({ ...preparedTarget, rev: 2, value: {} }, { ...describedTarget, rev: 4, value: {} })
  const create = buildCreateOperation([{
    type,
    prepare: () => ({ payload: {}, expect: 'auto', expectTarget: preparedTarget, targets: [preparedTarget] }),
    describeTargets: () => ({ expectTarget: describedTarget, targets: [describedTarget] }),
  }])
  const result = await create(queue.db, scope, type, {}, queue.options)
  expect(result.kind).toBe('created')
  expect(result.operation.expect).toEqual({ rev: 2 })
  expect(await resolveExpect(queue.db, scope, preparedTarget)).toEqual({ after_op: result.operation.op_id })
  expect(await resolveExpect(queue.db, scope, describedTarget)).toEqual({ rev: 4 })
})

it('建班存在新班並使用描述函式的目標列', async () => {
  const { kind, classId, operation } = await createClass(queue.db, scope, classInput, queue.options)
  expect(kind).toBe('created')
  expect(classId).not.toBe(scope.classId)
  expect(await queue.list()).toEqual([])
  const newScope = { ...scope, classId }
  expect(await listOperations(queue.db, newScope)).toEqual([operation])
  const { targets } = await describeTargets(operation)
  expect(targets).toContainEqual(classTarget(classId))
  for (const target of targets) {
    expect(await resolveExpect(queue.db, newScope, target)).toEqual({ after_op: operation.op_id })
  }
})

const otherScope = { ...scope, classId: '測試另一班' }
const classDefinition = {
  type,
  prepare: input => ({ payload: {}, classId: input.classId, expect: 'auto' }),
  describeTargets: async ({ classId }) => {
    const target = classTarget(classId)
    return { targets: [target], expectTarget: target }
  },
}

it('一般操作班級不符時兩班皆無寫入，班級相同時照常建立', async () => {
  const create = buildCreateOperation([classDefinition])
  const result = await create(queue.db, scope, type, { classId: otherScope.classId }, queue.options)
  expect(result).toEqual({ kind: 'class_mismatch' })
  for (const context of [scope, otherScope]) {
    expect(await listOperations(queue.db, context)).toEqual([])
    expect(await resolveExpect(queue.db, context, classTarget(context.classId))).toEqual({ rev: 0 })
    const matching = await create(queue.db, context, type, { classId: context.classId }, queue.options)
    expect(matching.operation).toMatchObject({ client_seq: 1, classId: context.classId })
  }
})

it('帶建班標記的定義可用自訂班級', async () => {
  const create = buildCreateOperation([{ ...classDefinition, assignsClassId: true }])
  const result = await create(queue.db, scope, type, { classId: otherScope.classId }, queue.options)
  expect(result.operation.classId).toBe(otherScope.classId)
  expect(await queue.list()).toEqual([])
  expect(await listOperations(queue.db, otherScope)).toEqual([result.operation])
})

it('建立當下描述函式能用班級編號讓版本接續', async () => {
  const create = buildCreateOperation([classDefinition])
  const target = classTarget(scope.classId)
  await queue.seed({ ...target, rev: 2, value: {} })
  const first = await create(queue.db, scope, type, {}, queue.options)
  const second = await create(queue.db, scope, type, {}, queue.options)
  expect(first.operation.expect).toEqual({ rev: 2 })
  expect(second.operation.expect).toEqual({ after_op: first.operation.op_id })
})

it('準備結果有未定義的目標列欄位時仍優先於描述結果', async () => {
  const create = buildCreateOperation([{
    ...classDefinition,
    prepare: () => ({ payload: {}, targets: undefined, expectTarget: undefined }),
  }])
  const result = await create(queue.db, scope, type, {}, queue.options)
  expect(result.kind).toBe('created')
  expect(await resolveExpect(queue.db, scope, classTarget(scope.classId))).toEqual({ rev: 0 })
})

it.each([
  ['type', 'test.other', type],
  ['status', 'sending', 'queued'],
  ['client_seq', 90, 1],
])('準備結果不能覆寫 %s', async (field, override, stored) => {
  const write = vi.spyOn(storage, 'createOperations')
  const create = buildCreateOperation([{
    type,
    prepare: () => ({ payload: {}, [field]: override }),
    describeTargets: () => ({ targets: [] }),
  }])
  const result = await create(queue.db, scope, type, {}, queue.options)
  expect(result.operation[field]).toBe(stored)
  const [input] = write.mock.calls[0][2]
  expect(Object.keys(input).sort()).toEqual(['expect', 'expectTarget', 'payload', 'targets', 'type'])
})
