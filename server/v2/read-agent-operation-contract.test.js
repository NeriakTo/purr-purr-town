import { expect, test } from 'vitest'
import * as history from '../../src/revamp/village-history/agent-history-model.js'
import { describeDatabase, useTestDatabase } from '../db-v2/test-support/suite.js'
import { createMcpTools } from './mcp/tools.js'
import * as read from './read/agent-batches.js'

describeDatabase('小野寫入與摘要類型', () => {
  const db = useTestDatabase()

  test('SQL、MCP 公告及前後端摘要皆為同一組四十四種類型', async () => {
    const expected = new Set([
      'submission.set_status', 'points.adjust', 'points.apply_rule', 'op.undo', 'batch.undo',
      'task.create', 'task.update', 'task.void', 'task.restore', 'correction.require',
      'correction.mark_returned', 'correction.confirm', 'correction.redo', 'correction.cancel', 'correction.set_due',
      'tx.correct', 'shop.purchase', 'inventory.use', 'product.save', 'product.retire',
      'class.update_info', 'class.set_status', 'student.add', 'student.update_profile', 'student.set_enrollment',
      'student.set_exempt_rules', 'student.set_exempt_subjects', 'group.assign_students', 'group.save', 'announcement.save',
      'announcement.remove', 'seating.save',
      'payroll.run', 'duty.set', 'duty.pay', 'job.save', 'job.retire', 'job.set_assignees',
      'rule.save', 'rule.retire', 'setting.set',
      'comment.save', 'comment.set_lock', 'comment_assessment.save',
    ])
    const { rows } = await db().client.query('SELECT type FROM ppt.mcp_operation_registry()')
    expect(rows.map(({ type }) => type).sort(), 'SQL 登記').toEqual([...expected].sort())
    const { inputSchema } = createMcpTools().findTool('submit_operations')
    const advertised = inputSchema.properties.ops.items.oneOf.map(item => item.properties.type.const)
    expect(advertised.sort(), 'MCP 公告').toEqual([...expected].sort())
    expect(read.agentBatchSummaryTypes, '伺服器摘要').toEqual(expected)
    expect(history.agentHistorySummaryTypes, '前端摘要').toEqual(expected)
  })
})

test('伺服器摘要的可更正類型恰為指定的 35 種', () => {
  const expected = new Set([
    'class.create', 'class.update_info', 'class.set_status',
    'student.add', 'student.update_profile', 'student.set_enrollment', 'student.set_exempt_rules', 'student.set_exempt_subjects',
    'group.assign_students', 'group.save', 'task.create', 'task.update', 'task.void', 'task.restore',
    'submission.propose', 'correction.set_due', 'duty.set', 'product.save', 'product.retire',
    'job.save', 'job.retire', 'job.set_assignees', 'rule.save', 'rule.retire',
    'announcement.save', 'announcement.remove', 'seating.save', 'setting.set',
    'comment.save', 'comment.apply_generated', 'comment.set_lock', 'comment_assessment.save',
    'op.undo', 'batch.undo', 'schedule.correction_overdue',
  ])
  expect(read.agentBatchCorrectableTypes).toEqual(expected)
})
