import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import TaskOverviewCorrections from './TaskOverviewCorrections.jsx'

vi.mock('../correction/CorrectionTracking.jsx', () => ({ default: () => null }))

beforeEach(() => vi.stubGlobal('React', React))
afterEach(() => vi.unstubAllGlobals())

test('總覽逾期依座號排序，空座號依學生編號排在最後', () => {
  const ongoing = [
    { studentId: '08', person: { seat: null, name: '測試08' } },
    { studentId: '07', person: { name: '測試07' } },
    { studentId: '10', person: { seat: 10, name: '測試10' } },
    { studentId: '03', person: { seat: 3, name: '測試03' } },
  ].map(round => ({ ...round, id: round.studentId, taskId: 'task', overdue: true }))
  const data = {
    overview: { active: [{ id: 'task' }], ended: [], ongoing },
    rows: ongoing.map(round => ({
      entity: 'correction', key: { correction_id: round.id }, value: { task_id: round.taskId },
    })),
  }

  const markup = renderToStaticMarkup(React.createElement(TaskOverviewCorrections, { data }))
  const labels = Array.from(markup.matchAll(/<small>([^<]*)<\/small>/g), match => match[1])
  expect(labels).toEqual(['3 號 測試03 · 逾期', '10 號 測試10 · 逾期', '測試07 · 逾期', '測試08 · 逾期'])
})
