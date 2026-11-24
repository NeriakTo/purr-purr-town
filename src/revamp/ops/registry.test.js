import { expect, it } from 'vitest'
import { listOperations, resolveExpect } from '../storage/queue-storage.js'
import { setupQueue, scope } from './ledger-test-support.js'
import { buildCreateOperation, createClass, describeTargets } from './index.js'

const queue = setupQueue()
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
