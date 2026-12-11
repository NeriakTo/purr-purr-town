import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'
import RecordCorrection from './RecordCorrection.jsx'

globalThis.React = React

const probe = vi.hoisted(() => ({ projected: undefined, policy: {}, current: true }))
vi.mock('../app/use-class-write-policy.js', () => ({ useClassWritePolicy: () => probe.policy }))
vi.mock('../read/use-assignment-rows.js', () => ({ useAssignmentRows: () => probe.projected }))
vi.mock('../correction/work-correction.js', async importOriginal => ({
  ...await importOriginal(), isCurrentCorrectionClass: () => probe.current,
}))

const card = { taskId: 'synthetic-task', title: '合成作業' }
const student = {
  entity: 'student', key: { student_id: 's1' },
  value: { seat_number: 1, name: '測試01', enrollment_status: 'enrolled' },
}
const task = { entity: 'task', key: { task_id: card.taskId }, value: { voided: false } }
const voidedTask = { ...task, value: { voided: true } }
const archiveReason = '這個班已封存，不能再記'

test.each([
  { name: '資料未讀到', alerts: [], selected: 0 },
  { name: '作業可用', rows: [task, student], alerts: [], selected: 1 },
  { name: '作業作廢', rows: [voidedTask, student], alerts: ['這份作業已作廢，不能再記'], selected: 0 },
  { name: '已有名冊但缺作業列', rows: [student], alerts: ['找不到這份作業，不能再記'], selected: 0 },
  { name: '班級封存且作業作廢', rows: [voidedTask, student], reason: archiveReason, alerts: [archiveReason], selected: 0 },
  { name: '非目前班且缺作業列', rows: [student], current: false, alerts: [], selected: 0 },
])('$name時只顯示適用的頁尾提示', ({ rows, current = true, reason, alerts, selected }) => {
  probe.projected = rows && { rows }
  probe.current = current
  probe.policy = { reason }
  const markup = renderToStaticMarkup(React.createElement(RecordCorrection, { card }))
  expect(markup.match(/role="alert"/g) ?? []).toHaveLength(alerts.length)
  expect([...markup.matchAll(/<p role="alert" class="ppt-correction-error">([^<]*)<\/p>/g)].map(match => match[1]))
    .toEqual(alerts)
  expect(markup.match(/aria-pressed="true"/g) ?? []).toHaveLength(selected)
  if (selected === 0) expect(markup).toMatch(/<button type="submit"[^>]* disabled="">送出<\/button>/)
})
