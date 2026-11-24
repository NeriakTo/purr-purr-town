import { describe, expect, it } from 'vitest'
import { completionRate, NO_TASKS, ratePercent, rateRowsOf } from './completion-rate.js'

// 頁首達成率：今天截止、沒有作廢的作業 × 在學村民。
// 分子是準時、遲交、補交；分母扣掉請假與免交；待收、缺交、沒有繳交列算未完成、留在分母；不參與的繳交兩邊都不算。
const TODAY = '2026-11-25'
const task = (id, { due_on = TODAY, voided = false } = {}) => ({ entity: 'task', key: { task_id: id }, value: { due_on, voided } })
const student = (id, enrollment_status = 'enrolled') => ({ entity: 'student', key: { student_id: id }, value: { enrollment_status } })
const submission = (taskId, studentId, status, assignment_active = true) => ({
  entity: 'submission', key: { task_id: taskId, student_id: studentId }, value: { status, assignment_active },
})

// 一份作業、每位村民一種狀態。
function oneTask(statuses, { students } = {}) {
  const ids = statuses.map((_, index) => `s${index + 1}`)
  return {
    tasks: [task('t1')],
    students: students ?? ids.map(id => student(id)),
    submissions: statuses.flatMap((status, index) => (status === null ? [] : [submission('t1', ids[index], status)])),
    date: TODAY,
  }
}

describe('達成率的算法', () => {
  it('準時、遲交、補交都算完成', () => {
    expect(completionRate(oneTask(['on_time', 'late', 'makeup']))).toBe(1)
    expect(completionRate(oneTask(['on_time', 'pending']))).toBe(0.5)
    expect(completionRate(oneTask(['late', 'pending']))).toBe(0.5)
    expect(completionRate(oneTask(['makeup', 'pending']))).toBe(0.5)
  })

  it('請假、免交不進分母', () => {
    expect(completionRate(oneTask(['on_time', 'leave']))).toBe(1)
    expect(completionRate(oneTask(['on_time', 'exempt', 'pending']))).toBe(0.5)
  })

  it('待收、缺交算未完成、留在分母', () => {
    expect(completionRate(oneTask(['on_time', 'pending']))).toBe(0.5)
    expect(completionRate(oneTask(['on_time', 'missing', 'missing', 'on_time']))).toBe(0.5)
  })

  it('不參與的繳交（assignment_active 為 false）不進分子也不進分母', () => {
    const input = oneTask(['on_time', 'pending'])
    input.submissions.push(submission('t1', 's3', 'on_time', false), submission('t1', 's4', 'pending', false))
    input.students.push(student('s3'), student('s4'))
    expect(completionRate(input)).toBe(0.5)
  })

  it('作廢的作業與別天截止的作業不算', () => {
    const input = oneTask(['on_time', 'on_time'])
    input.tasks.push(task('voided', { voided: true }), task('yesterday', { due_on: '2026-11-24' }), task('tomorrow', { due_on: '2026-11-26' }))
    for (const id of ['voided', 'yesterday', 'tomorrow']) input.submissions.push(submission(id, 's1', 'pending'), submission(id, 's2', 'missing'))
    expect(completionRate(input)).toBe(1)
    expect(completionRate({ ...input, tasks: input.tasks.filter(row => row.key.task_id !== 't1') })).toBe(NO_TASKS)
  })

  it('在家自學與轉出（以及封存）的村民不算，只算在學', () => {
    const input = oneTask(['on_time', 'pending', 'pending', 'pending'], {
      students: [student('s1'), student('s2', 'home_study'), student('s3', 'transferred'), student('s4', 'archived')],
    })
    expect(completionRate(input)).toBe(1)
  })

  it('在學村民沒有這份作業的繳交列時算未完成、留在分母', () => {
    expect(completionRate(oneTask(['on_time', null]))).toBe(0.5)
    expect(completionRate(oneTask([null, null]))).toBe(0)
  })

  it('多份作業時分子分母一起加總（不是各份平均）', () => {
    const input = {
      tasks: [task('a'), task('b')],
      students: [student('s1'), student('s2'), student('s3')],
      submissions: [
        submission('a', 's1', 'on_time'), submission('a', 's2', 'on_time'), submission('a', 's3', 'leave'),
        submission('b', 's1', 'pending'), submission('b', 's2', 'pending'), submission('b', 's3', 'on_time'),
      ],
      date: TODAY,
    }
    expect(completionRate(input)).toBe(3 / 5)
  })

  it('沒有作業時回「沒有作業」，顯示成 0%；有作業但人人請假或免交時是 0', () => {
    const empty = { tasks: [], submissions: [], students: [student('s1')], date: TODAY }
    expect(completionRate(empty)).toBe(NO_TASKS)
    expect(ratePercent(NO_TASKS)).toBe(0)
    expect(completionRate(oneTask(['leave', 'exempt']))).toBe(0)
    expect(completionRate({ ...oneTask(['on_time']), students: [] })).toBe(0)
  })

  it('百分比四捨五入到整數（含小數點運算的誤差：7/40 是 17.5，進位成 18）', () => {
    expect(ratePercent(7 / 40)).toBe(18)
    expect(ratePercent(1 / 8)).toBe(13)
    expect(ratePercent(2 / 3)).toBe(67)
    expect(ratePercent(1 / 3)).toBe(33)
    expect(ratePercent(0.004)).toBe(0)
    expect(ratePercent(0.995)).toBe(100)
    expect(ratePercent(0)).toBe(0)
    expect(ratePercent(1)).toBe(100)
  })

  it('輸入不對時丟錯（日期不是 YYYY-MM-DD、列不是陣列、比例不在 0 到 1）', () => {
    expect(() => completionRate({ ...oneTask(['on_time']), date: '2026/11/25' })).toThrow(TypeError)
    expect(() => completionRate({ ...oneTask(['on_time']), tasks: null })).toThrow(TypeError)
    expect(() => ratePercent(1.2)).toThrow(TypeError)
    expect(() => ratePercent(Number.NaN)).toThrow(TypeError)
  })
})

describe('從整班的列挑出算達成率要的三種', () => {
  it('依 entity 分成作業、繳交、村民，其他實體不要', () => {
    const rows = [task('t1'), student('s1'), submission('t1', 's1', 'on_time'), { entity: 'class', key: {}, value: {} }]
    expect(rateRowsOf(rows)).toEqual({ tasks: [rows[0]], students: [rows[1]], submissions: [rows[2]] })
  })
})
