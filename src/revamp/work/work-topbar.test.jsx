import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import WorkTopBar from './WorkTopBar.jsx'

// 頁首的達成率：讀預估結果、用這台裝置的今天算。讀到之前不畫百分比與填色（格子照留），不先閃 0%。
// 測試設定沒有 React 外掛，.jsx 以傳統 JSX 轉成 React.createElement，所以先把 React 放到全域。
globalThis.React = React
const h = React.createElement

const probe = vi.hoisted(() => ({ projected: undefined, projectors: null }))

vi.mock('../read/use-assignment-rows.js', () => ({
  useAssignmentRows: projectors => {
    probe.projectors = projectors
    return probe.projected
  },
}))
vi.mock('../map/today.js', async importOriginal => ({ ...await importOriginal(), useDeviceDate: () => '2026/11/25' }))

const TODAY = '2026-11-25'
const rows = statuses => [
  { entity: 'task', key: { task_id: 't1' }, value: { due_on: TODAY, voided: false } },
  ...statuses.map((status, index) => ({ entity: 'student', key: { student_id: `s${index}` }, value: { enrollment_status: 'enrolled' } })),
  ...statuses.map((status, index) => ({ entity: 'submission', key: { task_id: 't1', student_id: `s${index}` }, value: { status, assignment_active: true } })),
]

function render(projected) {
  probe.projected = projected
  return renderToStaticMarkup(h(WorkTopBar, { classroomName: '測試班', summary: undefined, onOpenConnection: () => {} }))
}

const valueOf = html => html.match(/<span class="ppt-work-topbar__rate-value">([^<]*)<\/span>/)?.[1]

describe('頁首的達成率', () => {
  it('讀到之前：「達成率」與進度條的格子都在，沒有百分比、沒有填色', () => {
    const html = render(undefined)
    expect(html).toContain('達成率')
    expect(html).toContain('class="ppt-work-topbar__bar"')
    expect(valueOf(html)).toBe('')
    expect(html).not.toContain('ppt-work-topbar__fill')
    expect(html).not.toContain('%')
  })

  it('讀到之後：百分比照算法、填色寬度是比例；讀的是含預估函式的整班預估結果', async () => {
    const html = render({ rows: rows(['on_time', 'late', 'makeup', 'pending', 'missing', 'leave', 'exempt']), unprojectedOperations: [] })
    expect(valueOf(html)).toBe('60%')
    expect(html).toContain('<i class="ppt-work-topbar__fill" style="width:60%"></i>')
    const { projectors } = await import('../ops/index.js')
    expect(probe.projectors).toBe(projectors)
  })

  it('今天沒有作業時是 0%，填色寬 0', () => {
    const html = render({ rows: [], unprojectedOperations: [] })
    expect(valueOf(html)).toBe('0%')
    expect(html).toContain('<i class="ppt-work-topbar__fill" style="width:0%"></i>')
  })

  it('百分比四捨五入，填色寬度用沒有四捨五入的比例', () => {
    const html = render({ rows: rows(['on_time', 'pending', 'pending']), unprojectedOperations: [] })
    expect(valueOf(html)).toBe('33%')
    expect(html).toMatch(/style="width:33\.33333\d*%"/)
  })
})
