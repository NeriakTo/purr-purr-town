import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import Plaza from './Plaza.jsx'

// 村民廣場的畫面結構（伺服器端繪製成字串比對）：讀預估結果、用這台裝置的今天，畫面只讀純函式的結果。
// 外觀與位置由 e2e/plaza-*.spec.js 在瀏覽器量。
globalThis.React = React
const h = React.createElement

const probe = vi.hoisted(() => ({ projected: undefined, projectors: null, policy: {} }))
vi.mock('../app/use-class-write-policy.js', () => ({ useClassWritePolicy: () => probe.policy }))
vi.mock('../read/use-assignment-rows.js', () => ({
  useAssignmentRows: projectors => {
    probe.projectors = projectors
    return probe.projected
  },
}))
vi.mock('../map/today.js', async importOriginal => ({ ...await importOriginal(), useDeviceDate: () => '2026/11/25' }))
// 頭像網址表用到建置工具的圖檔清單寫法，測試用的轉譯器不支援，這裡換成假網址；頭像元件本身照用。
vi.mock('../avatar/image-urls.js', () => ({ avatarImageUrls: (key, size) => ({ x1: `/${key}-${size}.webp`, x2: `/${key}-${size * 2}.webp` }) }))

const TODAY = '2026-11-25'
const row = (entity, key, value, pendingOperations = []) => ({ entity, key, value, pendingOperations })
const student = (id, seat, extra = {}) => row('student', { student_id: id }, {
  name: `測試${String(seat).padStart(2, '0')}`, seat_number: seat, avatar: 'v2:cat', group_key: 'A', enrollment_status: 'enrolled', exempt_rules: [], ...extra,
})
const sub = (taskId, studentId, status) => row('submission', { task_id: taskId, student_id: studentId }, { status, assignment_active: true })

const ROWS = [
  row('group', { group_key: 'A' }, { name: 'A 小隊', leader_student_id: 's1' }),
  row('group', { group_key: 'B' }, { name: 'B 小隊', leader_student_id: null }),
  student('s1', 1), student('s2', 2), student('s3', 3, { group_key: 'B' }),
  row('task', { task_id: 't1' }, { due_on: TODAY, voided: false }),
  row('task', { task_id: 'p1' }, { due_on: '2026-11-24', voided: false }),
  sub('t1', 's1', 'on_time'), sub('t1', 's2', 'missing'), sub('t1', 's3', 'on_time'), sub('p1', 's1', 'missing'),
  row('account', { student_id: 's1' }, { balance: 1280, total_earned: 1280 }),
  row('submission_proposal', { task_id: 't1', student_id: 's1' }, { proposed_status: 'late', op_id: 'op1' }, [{ op_id: 'op1', status: 'queued' }]),
]

function render(projected) {
  probe.projected = projected
  return renderToStaticMarkup(h(Plaza))
}

const count = (html, pattern) => (html.match(pattern) ?? []).length

describe('村民廣場的畫面', () => {
  it('讀到之前：標題列照留（立體小圖加「村民廣場」），沒有卡片、沒有小隊', () => {
    const html = render(undefined)
    expect(html).toContain('村民廣場')
    expect(html).toMatch(/<h2 class="ppt-plaza__heading ppt-look-panel__title"><span class="ppt-icon"[^>]*aria-hidden="true"><img src="[^"]+" srcSet="[^"]+ 1x, [^"]+ 2x" alt="" width="20" height="20"\/><\/span>村民廣場<\/h2>/)
    expect(html).not.toContain('ppt-plaza-card')
    expect(html).not.toContain('ppt-plaza-squad')
  })

  it('讀的是含預估函式的整班預估結果', async () => {
    render({ rows: ROWS, unprojectedOperations: [] })
    const { projectors } = await import('../ops/index.js')
    expect(probe.projectors).toBe(projectors)
  })

  it('小隊依代號排序：小旗、組名、組長、達成率條與百分比；全員準時時「全員達成」取代達成率條', () => {
    const html = render({ rows: ROWS, unprojectedOperations: [] })
    const squads = [...html.matchAll(/data-ppt-squad="([^"]+)"/g)].map(match => match[1])
    expect(squads).toEqual(['A', 'B'])
    expect(html).toContain('<h3 class="ppt-plaza-squad__name">A 小隊</h3><span class="ppt-plaza-squad__leader">組長 測試01</span>')
    expect(html).toContain('<span class="ppt-plaza-bar" aria-hidden="true"><i class="ppt-plaza-bar__fill" style="width:50%"></i></span><span class="ppt-plaza-squad__pct">50%</span>')
    expect(html).toContain('<h3 class="ppt-plaza-squad__name">B 小隊</h3></div>')
    expect(html).toMatch(/<span class="ppt-plaza-allok ppt-look-tag ppt-look-tag--mint"><svg [^>]*>.*?<\/svg>全員達成<\/span><span class="ppt-plaza-squad__pct">100%<\/span>/)
    expect(count(html, /class="ppt-plaza-bar"/g)).toBe(1)
    expect(html).toMatch(/<svg class="ppt-plaza-flag"[^>]*aria-hidden="true"[^>]*>.*fill="var\(--ppt-flag-a\)"/)
  })

  it('村民卡：按鈕名稱、旗色、座號、標記依序、餘額、完成數、姓名；頭像用頭像元件', () => {
    const html = render({ rows: ROWS, unprojectedOperations: [] })
    expect(count(html, /<button type="button" class="ppt-plaza-card"/g)).toBe(3)
    const first = html.match(/<button type="button" class="ppt-plaza-card"[^>]*data-ppt-student="s1"[^>]*>.*?<\/button>/)[0]
    expect(first).toContain('title="開村民護照"')
    expect(first).toContain('aria-label="1號 測試01，欠交，待送，今天的作業完成數 1/1，餘額 1🍪"')
    expect(first).toContain('data-ppt-flag="a"')
    expect(first).toContain('<span class="ppt-plaza-card__seat">1</span>')
    expect([...first.matchAll(/ppt-plaza-mark--(\w+)/g)].map(match => match[1])).toEqual(['overdue', 'pending'])
    expect(first).toContain('<span class="ppt-plaza-card__balance" title="餘額">1🍪</span>')
    expect(first).toMatch(/<span class="ppt-plaza-card__done ppt-plaza-card__done--all" title="今天的作業完成數">1\/1<\/span>/)
    expect(first).toContain('<span class="ppt-plaza-card__name">測試01</span>')
    expect(first).toContain('data-avatar="cat"')
    const second = html.match(/<button type="button" class="ppt-plaza-card"[^>]*data-ppt-student="s2"[^>]*>.*?<\/button>/)[0]
    expect(second).toContain('<span class="ppt-plaza-card__done" title="今天的作業完成數">0/1</span>')
    expect(second).not.toContain('ppt-plaza-card__balance')
    // 昨天截止的那一份沒有繳交列，也算欠交
    expect([...second.matchAll(/ppt-plaza-mark--(\w+)/g)].map(match => match[1])).toEqual(['overdue'])
    const third = html.match(/<button type="button" class="ppt-plaza-card"[^>]*data-ppt-student="s3"[^>]*>/)[0]
    expect(third).toContain('data-ppt-flag="b"')
  })

  it('標題列五格：讀到之後才有，依序顯示都完成、有遲交、未完成、整天請假和待收', () => {
    expect(render(undefined)).not.toContain('ppt-plaza-tile')
    const html = render({ rows: ROWS, unprojectedOperations: [] })
    const tiles = [...html.matchAll(/<(span|button)[^>]*class="ppt-plaza-tile ppt-look-pill ppt-look-pill--(\w+)"[^>]*><span class="ppt-plaza-tile__number"><svg [^>]*>.*?<\/svg>(\d+)<\/span><span class="ppt-plaza-tile__label">([^<]+)<\/span><\/\1>/g)]
      .map(match => [match[1], match[2], Number(match[3]), match[4]])
    expect(tiles).toEqual([
      ['span', 'mint', 2, '都完成'], ['span', 'apricot', 0, '有遲交'], ['span', 'pink', 1, '未完成'],
      ['span', 'gray', 0, '整天請假'], ['span', 'sky', 0, '待收'],
    ])
    expect(html).not.toContain("待確認")
    expect(count(html, /title="/g)).toBe(count(html, /title="(開村民護照|新增村民|欠交|在家自學|待送|今天的作業完成數|餘額)"/g))
  })

  it('待分配：在學而且沒有小隊的村民，標題「待分配」加「N 人」，最後一格是「新增村民」；0 人時只有那一格', () => {
    const html = render({ rows: [...ROWS, student('s9', 9, { group_key: null })], unprojectedOperations: [] })
    expect(html).toMatch(/<div class="ppt-plaza-unassigned"><div class="ppt-plaza-unassigned__head"><h3 class="ppt-plaza-unassigned__name">待分配<\/h3><span class="ppt-plaza-unassigned__count">1 人<\/span><\/div><div class="ppt-plaza-grid"><button type="button" class="ppt-plaza-card[^"]*" data-ppt-flag="none" data-ppt-student="s9"[^>]*>.*?<\/button><button type="button" class="ppt-plaza-add" title="新增村民"><svg [^>]*>.*?<\/svg><span>新增村民<\/span><\/button><\/div><\/div>/)
    const empty = render({ rows: ROWS, unprojectedOperations: [] })
    expect(empty).toMatch(/<span class="ppt-plaza-unassigned__count">0 人<\/span><\/div><div class="ppt-plaza-grid"><button type="button" class="ppt-plaza-add"/)
  })

  it('班級寫入政策尚未讀到時保留廣場並停用新增入口', () => {
    probe.policy = undefined
    try {
      const html = render({ rows: ROWS, unprojectedOperations: [] })
      expect(html).toMatch(/class="ppt-plaza-add" title="新增村民" disabled=""/)
    } finally {
      probe.policy = {}
    }
  })

  it('在家自學與轉出封存兩條收合列：人數照算、0 人照樣出現、預設收起（不畫卡片）；順序在待分配之後', async () => {
    const rows = [...ROWS, student('s7', 7, { enrollment_status: 'home_study' }), student('s8', 8, { enrollment_status: 'transferred' }), student('s6', 6, { enrollment_status: 'archived' })]
    const html = render({ rows, unprojectedOperations: [] })
    const folds = [...html.matchAll(/<button type="button" class="ppt-plaza-fold" aria-expanded="(\w+)"><span>([^<]+)<\/span><svg [^>]*>(.*?)<\/svg><\/button>/g)].map(match => [match[1], match[2], match[3]])
    const chevronRight = (await import('./line-icons.js')).LINE_ICONS.chevR
    expect(folds).toEqual([['false', '在家自學 1 人', chevronRight], ['false', '轉出與封存 2 人', chevronRight]])
    for (const id of ['s6', 's7', 's8']) expect(html).not.toContain(`data-ppt-student="${id}"`)
    expect(html.indexOf('ppt-plaza-unassigned')).toBeLessThan(html.indexOf('ppt-plaza-fold'))
    const none = render({ rows: ROWS, unprojectedOperations: [] })
    expect(none).toContain('<span>在家自學 0 人</span>')
    expect(none).toContain('<span>轉出與封存 0 人</span>')
  })

  it('每一區的卡片都放在同一個格線類別裡', () => {
    const html = render({ rows: ROWS, unprojectedOperations: [] })
    expect(count(html, /<div class="ppt-plaza-grid">/g)).toBeGreaterThanOrEqual(2)
  })
})
