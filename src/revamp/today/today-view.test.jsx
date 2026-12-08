import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import TodayTasks from './TodayTasks.jsx'

// 今日任務的畫面結構（伺服器端繪製成字串比對）：讀預估結果、用這台裝置的今天，畫面只讀純函式的結果。
// 外觀、位置與互動由 e2e/today-*.spec.js 在瀏覽器量。
globalThis.React = React
const h = React.createElement

const probe = vi.hoisted(() => ({ projected: undefined, projectors: null }))
vi.mock('../app/use-app.js', () => ({
  useProjectedRows: projectors => {
    probe.projectors = projectors
    return probe.projected
  },
}))
vi.mock('../read/use-assignment-rows.js', () => ({
  useAssignmentRows: projectors => {
    probe.projectors = projectors
    return probe.projected
  },
}))
vi.mock('../map/today.js', async importOriginal => ({ ...await importOriginal(), useDeviceDate: () => '2026/11/25' }))

const TODAY = '2026-11-25'
const row = (entity, key, value, pendingOperations = []) => ({ entity, key, value, pendingOperations })
const task = (id, value, pendingOperations) => row('task', { task_id: id }, {
  title: '數學習作', task_type: '作業', page_text: null, published_on: '2026-11-24', due_on: TODAY, semester: '115-1', voided: false, ...value,
}, pendingOperations)
const ROWS = [
  row('student', { student_id: 's1' }, { name: '測試01', seat_number: 1, enrollment_status: 'enrolled' }),
  row('student', { student_id: 's2' }, { name: '測試02', seat_number: 2, enrollment_status: 'enrolled' }),
  task('t1', { page_text: 'p.12', published_on: '2026-11-20' }),
  task('t2', { title: '國語習作', page_text: '第 3 課' }, [{ op_id: 'op1', status: 'queued' }]),
  task('t3', { title: '作廢的作業', voided: true }),
  row('submission', { task_id: 't1', student_id: 's1' }, { status: 'makeup', assignment_active: true }),
]

function render(projected) {
  probe.projected = projected
  return renderToStaticMarkup(h(TodayTasks))
}

const count = (html, pattern) => (html.match(pattern) ?? []).length

describe('今日任務的畫面', () => {
  it('讀到之前：標題列（立體小圖加「今日任務」、投影模式鈕）與停用的「發布新任務」，沒有任務卡、沒有數字', () => {
    const html = render(undefined)
    expect(html).toMatch(/<h2 class="ppt-today__heading ppt-look-panel__title"><span class="ppt-icon"[^>]*aria-hidden="true"><img src="[^"]+" srcSet="[^"]+ 1x, [^"]+ 2x" alt="" width="20" height="20"\/><\/span>今日任務<\/h2>/)
    expect(html).toMatch(/<button type="button" class="ppt-look-icon-btn ppt-today__projection" title="投影模式" aria-label="投影模式">/)
    expect(html).toMatch(/<button type="button" class="ppt-look-btn ppt-look-btn--primary ppt-look-btn--lg ppt-today__publish" aria-expanded="false" disabled="">/)
    expect(html).not.toContain('ppt-today-card')
    expect(html).not.toContain('ppt-work-scroll')
    expect(html.replace(/<[^>]+>/g, '')).toBe('今日任務發布新任務')
  })

  it('讀的是含預估函式的整班預估結果', async () => {
    render({ rows: ROWS, unprojectedOperations: [] })
    const { projectors } = await import('../ops/index.js')
    expect(probe.projectors).toBe(projectors)
  })

  it('讀到之後：任務卡清單是欄內捲動區，照發布日排；作廢的不出現；作業名接頁碼、第二行照算法', () => {
    const html = render({ rows: ROWS, unprojectedOperations: [] })
    expect(html).toMatch(/<button type="button" class="ppt-look-btn ppt-look-btn--primary ppt-look-btn--lg ppt-today__publish" aria-expanded="false">/)
    expect(html).toContain('<ul class="ppt-work-scroll ppt-today__list">')
    expect(count(html, /<li class="ppt-today-card"/g)).toBe(2)
    expect(html.indexOf('數學習作 p.12')).toBeLessThan(html.indexOf('國語習作 第 3 課'))
    expect(html).not.toContain('作廢的作業')
    expect(html).toContain('<span class="ppt-today-card__detail"><span>截止今天</span> <i class="ppt-today-card__dot" aria-hidden="true"></i><span>待收 <b>1</b></span> <i class="ppt-today-card__dot" aria-hidden="true"></i><span>完成 <b>1/2</b></span></span>')
    expect(html).toContain('aria-label="數學習作 p.12，截止今天，待收 1，完成 1/2"')
  })

  it('只有作業列有待送的那張卡帶待送標記（16×16 方框裡的向上箭頭，名稱「待送」），按鈕名稱接「，待送」', () => {
    const html = render({ rows: ROWS, unprojectedOperations: [] })
    expect(count(html, /class="ppt-today-card__queued"/g)).toBe(1)
    expect(html).toMatch(/aria-label="國語習作 第 3 課，截止今天，待收 2，完成 0\/2，待送"><span class="ppt-today-card__head"><span class="ppt-look-tag ppt-today-card__type">作業<\/span><span class="ppt-today-card__name">國語習作 第 3 課<\/span><span class="ppt-today-card__queued" title="待送"><svg class="ppt-line-icon"/)
  })

  it('「更多」帶 aria-haspopup="menu" 與 aria-expanded；關著時沒有選單、也沒有表單', () => {
    const html = render({ rows: ROWS, unprojectedOperations: [] })
    expect(count(html, /aria-label="更多" title="更多" aria-haspopup="menu" aria-expanded="false"><svg/g)).toBe(2)
    expect(html).not.toContain('role="menu"')
    expect(html).not.toContain('ppt-today-form')
  })

  it('今天沒有作業時，「發布新任務」下面什麼都不放', () => {
    const html = render({ rows: ROWS.filter(item => item.entity !== 'task'), unprojectedOperations: [] })
    expect(html).not.toContain('ppt-today__list')
    expect(html.endsWith('<span>發布新任務</span></button>')).toBe(true)
  })
})
