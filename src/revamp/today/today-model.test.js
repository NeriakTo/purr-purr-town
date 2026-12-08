import { describe, expect, it } from 'vitest'
import { buildTodayTasks, DEFAULT_TASK_TYPES, nextDay, taskName, taskTypesOf } from './today-model.js'

// 今日任務的純函式：今天的任務卡（哪些作業、順序、作業名、待收與完成數、待送標記）與發布表單的預設值。
const TODAY = '2026-11-25'
const row = (entity, key, value, pendingOperations = []) => ({ entity, key, value, pendingOperations })
const student = (id, seat, enrollment = 'enrolled') => row('student', { student_id: id }, {
  name: `測試${String(seat).padStart(2, '0')}`, seat_number: seat, avatar: 'v2:cat', group_key: 'A', enrollment_status: enrollment, exempt_rules: [],
})
const task = (id, value = {}, pendingOperations = []) => row('task', { task_id: id }, {
  title: '數學習作', task_type: '作業', page_text: null, published_on: '2026-11-24', due_on: TODAY, semester: '115-1', voided: false, ...value,
}, pendingOperations)
const sub = (taskId, studentId, status, extra = {}) => row('submission', { task_id: taskId, student_id: studentId }, { status, assignment_active: true, ...extra })
const QUEUED = [{ op_id: 'op-1', status: 'queued' }]

const STUDENTS = [student('s1', 1), student('s2', 2), student('s3', 3), student('s4', 4)]
const build = rows => buildTodayTasks({ rows, date: TODAY })
const only = rows => {
  const { cards } = build(rows)
  expect(cards).toHaveLength(1)
  return cards[0]
}

describe('今日任務：哪些作業出現', () => {
  it('只有今天截止、沒作廢的作業；明天截止與作廢的不出現', () => {
    const { cards } = build([
      ...STUDENTS,
      task('t-today'),
      task('t-tomorrow', { due_on: '2026-11-26' }),
      task('t-yesterday', { due_on: '2026-11-24' }),
      task('t-void', { voided: true }),
    ])
    expect(cards.map(card => card.taskId)).toEqual(['t-today'])
  })

  it('順序：發布日由舊到新；同一天照作業名；再照作業編號', () => {
    const { cards } = build([
      task('t3', { published_on: '2026-11-25', title: '國語習作' }),
      task('t1', { published_on: '2026-11-20', title: '社會習作' }),
      task('t5', { published_on: '2026-11-25', title: '數學習作' }),
      task('t4', { published_on: '2026-11-25', title: '數學習作' }),
      task('t2', { published_on: '2026-11-22', title: '自然習作' }),
    ])
    const collator = new Intl.Collator('zh-Hant-TW')
    expect(collator.compare('國語習作', '數學習作')).toBeLessThan(0)
    expect(cards.map(card => card.taskId)).toEqual(['t1', 't2', 't3', 't4', 't5'])
  })
})

describe('今日任務：卡上的字', () => {
  it('作業名：有頁碼時接一個半形空白再接頁碼；頁碼是 null 或空字串時只有標題', () => {
    expect(taskName({ title: '數學習作', page_text: 'p.12' })).toBe('數學習作 p.12')
    expect(taskName({ title: '國語習作', page_text: '第 3 課' })).toBe('國語習作 第 3 課')
    expect(taskName({ title: '社會習作', page_text: null })).toBe('社會習作')
    expect(taskName({ title: '社會習作', page_text: '' })).toBe('社會習作')
    const { cards } = build([task('t1', { page_text: 'p.12' }), task('t2', { title: '國語習作', page_text: '' })])
    expect(cards.map(card => card.title)).toEqual(['國語習作', '數學習作 p.12'])
  })

  it('第二行寫「截止今天｜待收 N｜完成 c/t」，按鈕名稱是作業名接第二行', () => {
    const card = only([...STUDENTS, task('t1', { page_text: 'p.12' }), sub('t1', 's1', 'on_time'), sub('t1', 's2', 'pending'), sub('t1', 's3', 'missing'), sub('t1', 's4', 'late')])
    expect(card.detail).toBe('截止今天｜待收 1｜完成 2/4')
    expect(card.label).toBe('數學習作 p.12，截止今天，待收 1，完成 2/4')
  })
})

describe('今日任務：待收與完成數', () => {
  it('沒有繳交列的在學村民算待收、算進分母', () => {
    const card = only([...STUDENTS, task('t1'), sub('t1', 's1', 'on_time')])
    expect(card).toMatchObject({ pending: 3, done: 1, total: 4 })
  })

  it('補交算完成（準時、遲交、補交三種）', () => {
    const card = only([...STUDENTS, task('t1'), sub('t1', 's1', 'on_time'), sub('t1', 's2', 'late'), sub('t1', 's3', 'makeup'), sub('t1', 's4', 'missing')])
    expect(card).toMatchObject({ pending: 0, done: 3, total: 4 })
  })

  it('請假、免交、不參與不進分母；缺交算進分母但不算完成', () => {
    const card = only([
      ...STUDENTS, student('s5', 5), task('t1'),
      sub('t1', 's1', 'leave'), sub('t1', 's2', 'exempt'), sub('t1', 's3', 'on_time', { assignment_active: false }), sub('t1', 's4', 'missing'), sub('t1', 's5', 'on_time'),
    ])
    expect(card).toMatchObject({ pending: 0, done: 1, total: 2 })
  })

  it('只算在學的村民：在家自學、轉出、封存的不算（有繳交列也不算）', () => {
    const card = only([
      student('s1', 1), student('s2', 2, 'home_study'), student('s3', 3, 'transferred'), student('s4', 4, 'archived'), task('t1'),
      sub('t1', 's1', 'on_time'), sub('t1', 's2', 'on_time'), sub('t1', 's3', 'pending'),
    ])
    expect(card).toMatchObject({ pending: 0, done: 1, total: 1 })
  })
})

describe('今日任務：待送標記', () => {
  it('作業列有還沒送到的變更時帶待送，按鈕名稱後面接「，待送」', () => {
    const { cards } = build([task('t1', {}, QUEUED), task('t2', { title: '國語習作' })])
    expect(cards.map(card => [card.taskId, card.queued])).toEqual([['t2', false], ['t1', true]])
    expect(cards[1].label).toBe('數學習作，截止今天，待收 0，完成 0/0，待送')
  })

  it('只有繳交列有待送時，任務卡不帶待送', () => {
    const card = only([...STUDENTS, task('t1'), row('submission', { task_id: 't1', student_id: 's1' }, { status: 'on_time', assignment_active: true }, QUEUED)])
    expect(card.queued).toBe(false)
    expect(card).toMatchObject({ done: 1, pending: 3 })
  })
})

describe('發布表單的預設值', () => {
  it('任務類型：沒有 taskTypes 設定時用新班預設、預設選第一項；有設定時照設定', () => {
    expect(build([]).form).toMatchObject({ taskTypes: [...DEFAULT_TASK_TYPES], taskType: '作業' })
    const setting = row('setting', { key: 'taskTypes' }, { value: ['考試', '作業', '考試', '', 3] })
    expect(taskTypesOf([setting])).toEqual(['考試', '作業'])
    expect(build([setting]).form).toMatchObject({ taskTypes: ['考試', '作業'], taskType: '考試' })
    expect(taskTypesOf([row('setting', { key: 'taskTypes' }, { value: [] })])).toEqual([...DEFAULT_TASK_TYPES])
    expect(taskTypesOf([row('setting', { key: 'currency' }, { value: ['作業'] })])).toEqual([...DEFAULT_TASK_TYPES])
  })

  it('截止日是隔天（跨月、跨年、閏年都照日曆）', () => {
    expect(build([]).form.dueOn).toBe('2026-11-26')
    expect(nextDay('2026-11-30')).toBe('2026-12-01')
    expect(nextDay('2026-12-31')).toBe('2027-01-01')
    expect(nextDay('2028-02-28')).toBe('2028-02-29')
    expect(nextDay('2027-02-28')).toBe('2027-03-01')
  })

  it('指派對象的人數：在學村民的人數（同發布作業「沒有另外指定時」的名單）', () => {
    expect(build(STUDENTS).form.assigneeCount).toBe(4)
    expect(build([...STUDENTS, student('s5', 5, 'home_study'), student('s6', 6, 'transferred')]).form.assigneeCount).toBe(4)
  })

  it('輸入不對時丟錯', () => {
    expect(() => buildTodayTasks({ rows: null, date: TODAY })).toThrow(TypeError)
    expect(() => buildTodayTasks({ rows: [], date: '2026/11/25' })).toThrow(TypeError)
    expect(() => nextDay('明天')).toThrow(TypeError)
  })
})
