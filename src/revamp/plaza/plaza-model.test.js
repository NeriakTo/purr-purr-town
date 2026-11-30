import { describe, expect, it } from 'vitest'
import { balanceBadge, buildPlaza, currencyOf, NOT_ASSIGNED, statusOf } from './plaza-model.js'

// 村民廣場的算法（純函式）：輸入整班的列（預估結果的列，形狀照讀取格式的版本列）與日期，輸出畫面要的每一個值。
const TODAY = '2026-11-25'
const YESTERDAY = '2026-11-24'
const TOMORROW = '2026-11-26'

const row = (entity, key, value, pendingOperations = []) => ({ entity, key, value, pendingOperations })
const student = (id, seat, extra = {}) => row('student', { student_id: id }, {
  name: `測試${String(seat).padStart(2, '0')}`, seat_number: seat, avatar: `v2:cat`, group_key: 'A', enrollment_status: 'enrolled', exempt_rules: [], ...extra,
})
const task = (id, extra = {}) => row('task', { task_id: id }, { title: id, due_on: TODAY, voided: false, ...extra })
const sub = (taskId, studentId, status, extra = {}) => row('submission', { task_id: taskId, student_id: studentId }, { status, assignment_active: true, ...extra })
const inactive = (taskId, studentId) => sub(taskId, studentId, 'pending', { assignment_active: false })
const group = (code, name, leader = null) => row('group', { group_key: code }, { name, leader_student_id: leader })
const account = (studentId, balance) => row('account', { student_id: studentId }, { balance, total_earned: balance })
const proposal = (taskId, studentId, proposed) => row('submission_proposal', { task_id: taskId, student_id: studentId }, { proposed_status: proposed, op_id: 'op' }, [{ op_id: 'op', status: 'queued' }])
const confirmation = (id, taskId, studentId, extra = {}) => row('confirmation', { confirmation_id: id }, {
  kind: 'leader_proposal', status: 'pending', task_id: taskId, student_id: studentId, proposed_status: 'on_time', batch_id: null,
  held_reason: null, created_at: '2026-11-24T00:00:00Z', created_op_id: id, processed_op_id: null, processed_at: null, ...extra,
})

// 一位村民、每份作業一種狀態（null 代表沒有繳交列，'inactive' 代表不參與）。
function oneStudent(statuses, extra = {}) {
  const rows = [student('s1', 1, extra)]
  statuses.forEach((status, index) => {
    rows.push(task(`t${index}`))
    if (status === 'inactive') rows.push(inactive(`t${index}`, 's1'))
    else if (status !== null) rows.push(sub(`t${index}`, 's1', status))
  })
  return rows
}
const countsOf = statuses => buildPlaza({ rows: oneStudent(statuses), date: TODAY }).counts
const cardOf = (rows, studentId = 's1') => {
  const plaza = buildPlaza({ rows, date: TODAY })
  return [...plaza.squads.flatMap(squad => squad.cards), ...plaza.unassigned, ...plaza.homeStudy, ...plaza.departed]
    .find(card => card.studentId === studentId)
}

describe('沒有繳交列與不參與', () => {
  it('沒有繳交列當成還沒點收（待收）；不參與另外標記；其他照繳交列的狀態', () => {
    expect(statusOf(undefined)).toBe('pending')
    expect(statusOf({ status: 'missing', assignment_active: false })).toBe(NOT_ASSIGNED)
    expect(statusOf({ status: 'late', assignment_active: true })).toBe('late')
  })
})

describe('標題列六格', () => {
  it('都完成：可算的那幾份至少一份、都是準時、遲交或補交；請假與免交不算進去', () => {
    expect(countsOf(['on_time', 'late', 'makeup']).allDone).toBe(1)
    expect(countsOf(['on_time', 'leave', 'exempt']).allDone).toBe(1)
    expect(countsOf(['leave', 'exempt']).allDone).toBe(0)
    expect(countsOf(['on_time', 'pending']).allDone).toBe(0)
    expect(countsOf(['on_time', 'inactive']).allDone).toBe(1)
  })

  it('有遲交：有一份遲交就算（不是全部遲交）', () => {
    expect(countsOf(['late', 'on_time']).hasLate).toBe(1)
    expect(countsOf(['late', 'missing']).hasLate).toBe(1)
    expect(countsOf(['on_time', 'makeup']).hasLate).toBe(0)
  })

  it('未完成：可算的那幾份裡有一份不是準時、遲交、補交；沒有繳交列也算', () => {
    expect(countsOf(['on_time', 'missing']).incomplete).toBe(1)
    expect(countsOf(['on_time', 'pending']).incomplete).toBe(1)
    expect(countsOf(['on_time', null]).incomplete).toBe(1)
    expect(countsOf(['leave', 'exempt']).incomplete).toBe(0)
    expect(countsOf(['on_time', 'inactive']).incomplete).toBe(0)
  })

  it('整天請假：每一份都是請假，至少一份；不參與的那一份當成沒有', () => {
    expect(countsOf(['leave', 'leave']).allLeave).toBe(1)
    expect(countsOf(['leave', 'inactive']).allLeave).toBe(1)
    expect(countsOf(['leave', 'exempt']).allLeave).toBe(0)
    expect(countsOf(['inactive', 'inactive']).allLeave).toBe(0)
  })

  it('待收：有一份還是待收；沒有繳交列也算待收', () => {
    expect(countsOf(['on_time', 'pending']).pending).toBe(1)
    expect(countsOf(['on_time', null]).pending).toBe(1)
    expect(countsOf(['on_time', 'missing']).pending).toBe(0)
    expect(countsOf(['on_time', 'inactive']).pending).toBe(0)
  })

  it('只算在學村民、今天截止而且沒作廢的作業；今天沒有作業時前五格是 0', () => {
    const rows = [
      student('s1', 1), student('s2', 2, { enrollment_status: 'home_study' }), student('s3', 3, { enrollment_status: 'transferred' }),
      task('t1'), task('t2', { voided: true }), task('t3', { due_on: TOMORROW }),
      sub('t1', 's1', 'on_time'), sub('t1', 's2', 'missing'), sub('t1', 's3', 'missing'), sub('t2', 's1', 'missing'), sub('t3', 's1', 'missing'),
    ]
    expect(buildPlaza({ rows, date: TODAY }).counts).toEqual({ allDone: 1, hasLate: 0, incomplete: 0, allLeave: 0, pending: 0, toConfirm: 0 })
    const empty = buildPlaza({ rows: [student('s1', 1), task('t9', { due_on: YESTERDAY })], date: TODAY })
    expect(empty.counts).toEqual({ allDone: 0, hasLate: 0, incomplete: 0, allLeave: 0, pending: 0, toConfirm: 0 })
    expect(empty.hasTasks).toBe(false)
  })

  it('多位村民各算一次（都是人數）', () => {
    const rows = [student('s1', 1), student('s2', 2), student('s3', 3), task('t1'), task('t2'),
      sub('t1', 's1', 'on_time'), sub('t2', 's1', 'late'), sub('t1', 's2', 'late'), sub('t2', 's2', 'missing'), sub('t1', 's3', 'leave')]
    expect(buildPlaza({ rows, date: TODAY }).counts).toEqual({ allDone: 1, hasLate: 2, incomplete: 2, allLeave: 0, pending: 1, toConfirm: 0 })
  })
})

describe('待確認（學生點收提議的筆數）', () => {
  const base = [student('s1', 1), student('s2', 2), task('t1'), task('t0', { due_on: YESTERDAY })]
  const toConfirm = rows => buildPlaza({ rows: [...base, ...rows], date: TODAY }).counts.toConfirm

  it('預估結果的提議列有提議狀態就算一筆；不限今天的作業', () => {
    expect(toConfirm([proposal('t1', 's1', 'on_time')])).toBe(1)
    expect(toConfirm([proposal('t1', 's1', 'on_time'), proposal('t0', 's2', 'late')])).toBe(2)
  })

  it('沒有預估的提議列時看確認列：學生點收提議、還在等待才算', () => {
    expect(toConfirm([confirmation('c1', 't1', 's1')])).toBe(1)
    expect(toConfirm([confirmation('c1', 't1', 's1', { status: 'confirmed' })])).toBe(0)
    expect(toConfirm([confirmation('c1', 't1', 's1', { status: 'rejected' })])).toBe(0)
  })

  it('預估的提議列蓋過確認列：老師剛改狀態、提議被清掉時不算', () => {
    expect(toConfirm([confirmation('c1', 't1', 's1'), proposal('t1', 's1', null)])).toBe(0)
    expect(toConfirm([confirmation('c1', 't1', 's1'), proposal('t1', 's1', 'late')])).toBe(1)
  })

  it('小野暫緩不算', () => {
    expect(toConfirm([confirmation('c1', null, null, { kind: 'agent_held', proposed_status: null, held_reason: 'max_students_per_call' })])).toBe(0)
  })

  it('卡片：這位村民有一筆以上就有學生點收待確認標記', () => {
    const rows = [...base, confirmation('c1', 't0', 's2')]
    expect(cardOf(rows, 's2').markers.proposal).toBe(true)
    expect(cardOf(rows, 's1').markers.proposal).toBe(false)
  })
})

describe('小隊達成率（只算準時）', () => {
  const squadOf = (statuses, extra = []) => buildPlaza({ rows: [...oneStudent(statuses), ...extra], date: TODAY }).squads[0]

  it('準時算進分子；遲交與補交不算、但留在分母', () => {
    expect(squadOf(['on_time', 'late', 'makeup'])).toMatchObject({ done: 1, counted: 3, percent: 33, allOnTime: false })
  })

  it('請假與免交不進分母；不參與不進分子也不進分母；沒有繳交列算未完成、留在分母', () => {
    expect(squadOf(['on_time', 'leave', 'exempt'])).toMatchObject({ done: 1, counted: 1, percent: 100, allOnTime: true })
    expect(squadOf(['on_time', 'inactive'])).toMatchObject({ done: 1, counted: 1, allOnTime: true })
    expect(squadOf(['on_time', null])).toMatchObject({ done: 1, counted: 2, percent: 50, allOnTime: false })
    expect(squadOf(['on_time', 'pending', 'missing'])).toMatchObject({ done: 1, counted: 3 })
  })

  it('今天沒有作業或分母是 0 時是 0%，沒有全員達成；百分比四捨五入', () => {
    expect(squadOf([])).toMatchObject({ done: 0, counted: 0, ratio: 0, percent: 0, allOnTime: false })
    expect(squadOf(['leave', 'exempt'])).toMatchObject({ counted: 0, percent: 0, allOnTime: false })
    const rows = [student('s1', 1), student('s2', 2), student('s3', 3), task('t1'), task('t2'),
      sub('t1', 's1', 'on_time'), sub('t2', 's1', 'on_time'), sub('t1', 's2', 'on_time'), sub('t2', 's2', 'on_time'), sub('t1', 's3', 'on_time'), sub('t2', 's3', 'missing')]
    const squad = buildPlaza({ rows, date: TODAY }).squads[0]
    expect(squad).toMatchObject({ done: 5, counted: 6, percent: 83, allOnTime: false })
    expect(squad.ratio).toBeCloseTo(5 / 6, 10)
  })

  it('只算這一隊在學的村民', () => {
    const rows = [student('s1', 1), student('s2', 2, { group_key: 'B' }), student('s3', 3, { enrollment_status: 'home_study' }), task('t1'),
      sub('t1', 's1', 'on_time'), sub('t1', 's2', 'missing'), sub('t1', 's3', 'missing')]
    const [squadA, squadB] = buildPlaza({ rows, date: TODAY }).squads
    expect(squadA).toMatchObject({ code: 'A', done: 1, counted: 1, allOnTime: true })
    expect(squadB).toMatchObject({ code: 'B', done: 0, counted: 1, allOnTime: false })
  })
})

describe('分區與順序', () => {
  const rows = [
    group('A', 'A 小隊', 's2'), group('B', 'B 小隊', 's9'), group('C', '空的隊', null),
    student('s1', 3, { group_key: 'B' }), student('s2', 2), student('s3', 1), student('s4', 4, { group_key: null }), student('s5', 5, { group_key: null }),
    student('s6', 6, { enrollment_status: 'home_study' }), student('s7', 8, { enrollment_status: 'archived' }), student('s8', 7, { enrollment_status: 'transferred' }),
    student('s9', 9, { group_key: 'B', enrollment_status: 'home_study' }), student('s10', 10, { group_key: 'g' }), student('s11', 11, { group_key: 'a' }),
  ]
  const plaza = buildPlaza({ rows, date: TODAY })

  it('小隊依代號排序，只放在學村民，沒有在學成員的隊不顯示；每區依座號排', () => {
    expect(plaza.squads.map(squad => squad.code)).toEqual(['A', 'B', 'a', 'g'])
    expect(plaza.squads[0].cards.map(card => card.seat)).toEqual([1, 2])
    expect(plaza.squads[1].cards.map(card => card.seat)).toEqual([3])
    expect(plaza.unassigned.map(card => card.seat)).toEqual([4, 5])
    expect(plaza.homeStudy.map(card => card.seat)).toEqual([6, 9])
    expect(plaza.departed.map(card => card.seat)).toEqual([7, 8])
  })

  it('組名照小隊列；找不到小隊列時寫「代號 小隊」；組長不在學或沒有組長時不寫', () => {
    expect(plaza.squads.map(squad => [squad.name, squad.leaderName])).toEqual([['A 小隊', '測試02'], ['B 小隊', null], ['a 小隊', null], ['g 小隊', null]])
  })

  it('旗色照小隊代號（大小寫不分），A 到 F 以外與待分配、收合區都用不屬於任何小隊的那一色', () => {
    expect(plaza.squads.map(squad => squad.flag)).toEqual(['a', 'b', 'a', 'none'])
    expect(plaza.squads[0].cards.map(card => card.flag)).toEqual(['a', 'a'])
    for (const card of [...plaza.unassigned, ...plaza.homeStudy, ...plaza.departed]) expect(card.flag).toBe('none')
  })
})

describe('卡片上的值', () => {
  it('完成數：今天有作業時才有；可算的份數都完成時打勾；補交、遲交算完成；全部請假或免交是 0/0', () => {
    expect(cardOf(oneStudent(['on_time', 'makeup', 'leave'])).progress).toEqual({ done: 2, total: 2, complete: true })
    expect(cardOf(oneStudent(['on_time', 'late', 'missing'])).progress).toEqual({ done: 2, total: 3, complete: false })
    expect(cardOf(oneStudent(['makeup', null])).progress).toEqual({ done: 1, total: 2, complete: false })
    expect(cardOf(oneStudent(['on_time', 'inactive'])).progress).toEqual({ done: 1, total: 1, complete: true })
    expect(cardOf(oneStudent(['leave', 'exempt'])).progress).toEqual({ done: 0, total: 0, complete: false })
    expect(cardOf(oneStudent([])).progress).toBeNull()
  })

  it('待送：這位村民的任何一列（不只村民列）有還沒送到的變更就有標記', () => {
    const queued = [{ op_id: 'op1', status: 'queued' }]
    const rows = [student('s1', 1), student('s2', 2), task('t1'), row('submission', { task_id: 't1', student_id: 's1' }, { status: 'on_time', assignment_active: true }, queued)]
    expect(cardOf(rows, 's1').markers.pending).toBe(true)
    expect(cardOf(rows, 's2').markers.pending).toBe(false)
    const viaAccount = [student('s1', 1), row('account', { student_id: 's1' }, { balance: 5, total_earned: 5 }, queued)]
    expect(cardOf(viaAccount).markers.pending).toBe(true)
    const viaStudent = [row('student', { student_id: 's1' }, student('s1', 1).value, queued)]
    expect(cardOf(viaStudent).markers.pending).toBe(true)
  })

  it('欠交：截止日早於今天、沒作廢的作業裡有一份不是準時、遲交、補交（請假、免交、沒有繳交列也算）；不參與不算', () => {
    const overdue = statusesBefore => {
      const rows = [student('s1', 1)]
      statusesBefore.forEach((status, index) => {
        rows.push(task(`p${index}`, { due_on: YESTERDAY }))
        if (status === 'inactive') rows.push(inactive(`p${index}`, 's1'))
        else if (status !== null) rows.push(sub(`p${index}`, 's1', status))
      })
      return cardOf(rows).markers.overdue
    }
    expect(overdue(['missing'])).toBe(true)
    expect(overdue(['leave'])).toBe(true)
    expect(overdue(['exempt'])).toBe(true)
    expect(overdue([null])).toBe(true)
    expect(overdue(['on_time', 'late', 'makeup'])).toBe(false)
    expect(overdue(['inactive'])).toBe(false)
    const voided = [student('s1', 1), task('p1', { due_on: YESTERDAY, voided: true }), sub('p1', 's1', 'missing'), task('t1'), sub('t1', 's1', 'missing')]
    expect(cardOf(voided).markers.overdue).toBe(false)
  })

  it('在家自學、轉出與封存的卡：沒有完成數、沒有欠交；在家自學另有標記；餘額、待送、提議照常', () => {
    const rows = [student('s1', 1, { enrollment_status: 'home_study' }), student('s2', 2, { enrollment_status: 'archived' }),
      task('t1'), task('p1', { due_on: YESTERDAY }), sub('t1', 's1', 'on_time'), sub('p1', 's1', 'missing'), account('s1', 250), confirmation('c1', 'p1', 's2')]
    expect(cardOf(rows, 's1')).toMatchObject({ inactive: true, progress: null, balance: '2🐟', markers: { overdue: false, homeStudy: true, pending: false, proposal: false } })
    expect(cardOf(rows, 's2')).toMatchObject({ inactive: true, progress: null, markers: { overdue: false, homeStudy: false, proposal: true } })
  })

  it('卡片名稱以「N號 姓名」開頭，接著標記短名稱、完成數與餘額', () => {
    const rows = [student('s1', 1), task('t1'), task('t2'), task('p1', { due_on: YESTERDAY }), sub('t1', 's1', 'on_time'), sub('p1', 's1', 'missing'),
      account('s1', 1280), proposal('t2', 's1', 'on_time')]
    const card = cardOf(rows)
    expect(card.title).toBe('1號 測試01')
    expect(card.label).toBe('1號 測試01，欠交，待送，學生點收待確認，今天的作業完成數 1/2，餘額 1🍪')
    const home = cardOf([student('s1', 7, { enrollment_status: 'home_study', name: '測試07' })])
    expect(home.label).toBe('7號 測試07，在家自學')
  })
})

describe('餘額徽章', () => {
  const defaults = currencyOf([])

  it('滿貓餅乾的匯率寫貓餅乾個數、滿小魚乾寫小魚乾條數、其餘寫積分；0 與負數不顯示', () => {
    expect(balanceBadge(90, defaults)).toBe('90💎')
    expect(balanceBadge(100, defaults)).toBe('1🐟')
    expect(balanceBadge(999, defaults)).toBe('9🐟')
    expect(balanceBadge(1000, defaults)).toBe('1🍪')
    expect(balanceBadge(1000000, defaults)).toBe('1000🍪')
    expect(balanceBadge(0, defaults)).toBeNull()
    expect(balanceBadge(-5, defaults)).toBeNull()
    expect(balanceBadge(undefined, defaults)).toBeNull()
  })

  it('匯率與圖示讀貨幣設定列；沒有那一列或值不合理時用新班的預設', () => {
    expect(defaults).toEqual({ baseIcon: '💎', tier1Rate: 100, tier1Icon: '🐟', tier2Rate: 1000, tier2Icon: '🍪' })
    const custom = currencyOf([row('setting', { key: 'currency' }, { value: { base: { icon: '⭐', name: '星星' }, tier1: { icon: '🐚', rate: 10, name: '貝殼' }, tier2: { icon: '💰', rate: '50', name: '錢袋' } } })])
    expect(custom).toEqual({ baseIcon: '⭐', tier1Rate: 10, tier1Icon: '🐚', tier2Rate: 50, tier2Icon: '💰' })
    expect(balanceBadge(9, custom)).toBe('9⭐')
    expect(balanceBadge(12, custom)).toBe('1🐚')
    expect(balanceBadge(120, custom)).toBe('2💰')
    const broken = currencyOf([row('setting', { key: 'currency' }, { value: { tier1: { rate: 0 }, tier2: { rate: 'abc' } } })])
    expect(broken).toEqual(defaults)
    const other = currencyOf([row('setting', { key: 'taskTypes' }, { value: ['作業'] })])
    expect(other).toEqual(defaults)
  })

  it('卡上的徽章讀 account 列的餘額', () => {
    expect(cardOf([student('s1', 1), account('s1', 455)]).balance).toBe('4🐟')
    expect(cardOf([student('s1', 1), account('s1', 0)]).balance).toBeNull()
    expect(cardOf([student('s1', 1)]).balance).toBeNull()
  })
})

describe('輸入檢查', () => {
  it('列不是陣列或日期格式不對時丟錯', () => {
    expect(() => buildPlaza({ rows: null, date: TODAY })).toThrow(TypeError)
    expect(() => buildPlaza({ rows: [], date: '2026/11/25' })).toThrow(TypeError)
  })
})

it('在學組長移到另一隊後，原小隊標題不顯示該組長', () => {
  const rows = [group('A', 'A 小隊', 's2'), student('s1', 1), student('s2', 2, { group_key: 'B' })]
  expect(buildPlaza({ rows, date: TODAY }).squads[0]).toMatchObject({ code: 'A', leaderName: null })
})
