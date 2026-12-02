import { expect, test } from 'vitest'
import { assignmentSummary, withTaskAssignments } from './task-assignments.js'

const task = { entity: 'task', key: { task_id: 'task' }, rev: 2, value: {} }
const student = (id, extra) => ({ entity: 'student', key: { student_id: id },
  value: { enrollment_status: 'enrolled' }, ...extra })
const submission = (id, status, active = true) => ({ entity: 'submission', key: { task_id: 'task', student_id: id },
  value: { status, assignment_active: active } })
const publish = (...ids) => ({ type: 'task.create', payload: { task_id: 'task', assignee_ids: ids } })
const late = { type: 'student.add', payload: { student_id: '03' } }

for (const [name, roster, marks, operations, ready, expected] of [
  ['手動選滿', [student('01'), student('02')], [], [publish('01', '02')], true, '全班'],
  ['後入班未指派', [student('01'), student('02'), student('03')], [], [publish('01', '02'), late], true, '選了 2 人'],
  ['免收與請假均算已指派', [student('01'), student('02'), student('03')],
    [submission('01', 'exempt'), submission('02', 'leave'), submission('03', 'pending', false)], [], false, '選了 2 人'],
  ['讀取未齊', [student('01'), student('02')], [submission('01', 'pending')], [], false, ''],
  ['歷史匯入可補記，晚加入不補記', [student('01'), student('02'), student('03')], [], [late], true, '選了 2 人'],
  ['舊任務無缺席證據', [student('01'), student('02')], [], [], true, '全班'],
  ['村民資料未讀齊', [student('01'), student('02', { incomplete: true, value: {} })], [], [], true, ''],
  ['完整名單仍有一筆繳交讀不齊', [student('01'), student('02')],
    [{ ...submission('02', 'pending'), incomplete: true }], [publish('01', '02')], true, ''],
  ['部分指派只計在籍發布對象', [student('01'), student('02'), student('03', { value: { enrollment_status: 'archived' } })],
    [], [publish('01', '03')], true, '選了 1 人'],
  ['全班發布後有村民離開仍顯示全班',
    [student('01'), student('02'), student('03', { value: { enrollment_status: 'archived' } })],
    [], [publish('01', '02', '03')], true, '全班'],
  ['部分指派只計在籍村民的有效繳交列',
    [student('01'), student('02'), student('03', { value: { enrollment_status: 'archived' } })],
    [submission('01', 'pending'), submission('03', 'pending')], [publish('01')], true, '選了 1 人'],
]) {
  test(name, () => {
    const rows = [task, ...roster, ...marks]
    const decorated = withTaskAssignments(rows, rows, [], operations, { readSyncedSeq: ready ? 1 : 0, seenSeq: 1 })
    expect(assignmentSummary(decorated, decorated[0])).toBe(expected)
  })
}
