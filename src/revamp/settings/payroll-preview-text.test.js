import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { PayrollPreview } from './PayrollPreview.jsx'

it('發薪預覽顯示發薪日、週期別、已發過與切換日', () => {
  const today = '2026-11-15'
  const students = new Map([
    ['01', { id: '01', name: '測試01', seat_number: 1, enrollment_status: 'enrolled' }],
    ['02', { id: '02', name: '測試02', seat_number: 2, enrollment_status: 'enrolled' }],
  ])
  const source = {
    cutoverDate: '2026-11-10',
    students,
    jobs: [
      { id: 'weekly', title: '合成每週職務', cycle: 'weekly', salary: 10, assignee_ids: ['01', '02'] },
      { id: 'monthly', title: '合成跨切換日職務', cycle: 'monthly', salary: 10, assignee_ids: ['02'] },
    ],
    payroll: [
      { job_id: 'weekly', pay_date: today, period: '2026-W46', first_day: '2026-11-09',
        needs_legacy_confirmation: false, paid_students: [{ student_id: '01', paid_on: '2026-11-13' }] },
      { job_id: 'monthly', pay_date: today, period: '2026-11', first_day: '2026-11-01',
        needs_legacy_confirmation: true, paid_students: [] },
    ],
  }
  vi.stubGlobal('React', React)
  try {
    const html = renderToStaticMarkup(React.createElement(PayrollPreview, { source, today }))
    expect.soft(html).toContain('<strong>發薪日</strong><strong>2026/11/15（今天）</strong>')
    expect.soft(html).toContain('<p>期別：2026/11/09～2026/11/15</p>')
    expect.soft(html).toContain('<b>已發過</b><span>1號 測試01 · 2026/11/13 發過</span>')
    expect.soft(html).toContain('<p>從 2026/11/01 起，早於切換日 2026/11/10</p>')
  } finally {
    vi.unstubAllGlobals()
  }
})
