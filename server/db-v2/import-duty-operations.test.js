import { beforeAll, expect, it } from 'vitest'
import { importConvertedClass } from './import/index.js'
import { classSnapshot } from './test-support/checks.js'
import { convertDuty, dutyCutover, dutyMarkers, dutySource, previousDutyDay } from './test-support/import-duty-fixtures.js'
import { importOptions } from './test-support/import-fixtures.js'
import { assignJob, expectPayrollRejection, payDuty, retireJob, runPayroll, saveJob, setDuty } from './test-support/payroll.js'
import { connectAsRole } from './test-support/roles.js'
import { commitOperation } from './test-support/schoolwork.js'
import { setSetting } from './test-support/settings.js'
import { describeDatabase, useTestDatabase } from './test-support/suite.js'

describeDatabase('匯入職務與值日後的既有操作', () => {
  const database = useTestDatabase()
  let owner
  beforeAll(async () => {
    owner = await connectAsRole(database(), 'ppt_owner')
  })

  async function importDuty(source, classStatus = 'active') {
    const converted = convertDuty(source)
    expect(converted.errors).toEqual([])
    const result = await importConvertedClass(owner, converted, { ...importOptions, classStatus })
    expect(result.status).toBe('imported')
    return {
      classId: result.class_id,
      jobs: converted.rows.jobs.map(row => row.id),
      students: converted.rows.students.map(row => row.id),
    }
  }

  it('OP-29 使用匯入日期版本 1 取代名單，新日期從版本 0 新建', async () => {
    const { client } = database()
    const { classId, students: [first, second] } = await importDuty(dutySource())
    const replaced = await commitOperation(client, setDuty(classId, dutyCutover, [first], { rev: 1 }))
    expect(replaced.changes).toMatchObject([{
      entity: 'duty', key: { date: dutyCutover }, prev_rev: 1, rev: 2,
      prev_value: { student_ids: [second, first] }, value: { student_ids: [first] },
    }])
    const created = await commitOperation(client, setDuty(classId, previousDutyDay, [second]))
    expect(created.changes).toMatchObject([{
      entity: 'duty', key: { date: previousDutyDay }, prev_rev: 0, rev: 1, value: { student_ids: [second] },
    }])
  })

  it('OP-28 略過匯入的一次性職務與跨切換日的週薪，值日職務回 duty_job', async () => {
    const { client } = database()
    const source = dutySource()
    const weekly = source.data.settings.jobs[1]
    const once = { ...weekly, id: 'once-payroll-fixture', cycle: 'once' }
    source.data.settings.jobs.push(once)
    source.data.settings.jobAssignments[once.id] = [dutyMarkers.studentId]
    source.data.settings.jobAssignments[weekly.id] = [dutyMarkers.studentId]
    const { classId, jobs: [duty, week, single], students: [first] } = await importDuty(source)
    const before = await classSnapshot(client, classId, { ignoreClassSequence: true })
    const receipt = await commitOperation(client, runPayroll(classId, [single, duty, week], { pay_date: dutyCutover }))
    expect(receipt).toMatchObject({ changes: [], result: {
      noop: true, paid: [], transactions: [], effects_added: [],
      skipped: [
        { job_id: single, period: 'once', student_id: null, reason: 'legacy_period' },
        { job_id: duty, period: null, student_id: null, reason: 'duty_job' },
        { job_id: week, period: '2026-W48', student_id: null, reason: 'legacy_period' },
      ],
    } })
    expect(await classSnapshot(client, classId, { ignoreClassSequence: true })).toBe(before)
    const confirmed = await commitOperation(client, runPayroll(classId, [single], {
      pay_date: dutyCutover, include_legacy_periods: true,
    }))
    expect(confirmed.result.paid).toMatchObject([{ job_id: single, student_id: first, amount: once.salary }])
  })

  it('OP-30 可找到切換日前的原日名單並回 legacy_period，老師明示可發放', async () => {
    const { client } = database()
    const { classId, students: [first, second] } = await importDuty(dutySource(previousDutyDay))
    const before = await classSnapshot(client, classId, { ignoreClassSequence: true })
    const op = payDuty(classId, previousDutyDay)
    const { rows } = await owner.query(`
      SELECT duty_date::text AS date, student_ids FROM ppt.daily_duties WHERE class_id = $1
    `, [classId])
    expect.soft(rows).toEqual([{ date: previousDutyDay, student_ids: [second, first] }])
    const receipt = await commitOperation(client, op)
    expect(receipt).toMatchObject({ changes: [], result: {
      noop: true, paid: [], transactions: [], effects_added: [],
      skipped: [first, second].sort().map(student_id => ({ student_id, date: previousDutyDay, reason: 'legacy_period' })),
    } })
    expect(await classSnapshot(client, classId, { ignoreClassSequence: true })).toBe(before)

    const confirmed = await commitOperation(client, payDuty(classId, previousDutyDay, { include_legacy_periods: true }))
    expect(confirmed.result.paid.map(row => row.student_id)).toEqual([first, second].sort())
  })

  it('啟用班切換日 OP-30 首次發薪，之後以不同操作 ID 由新版效果攔重', async () => {
    const { client } = database()
    const source = dutySource()
    const [job] = source.data.settings.jobs
    const { classId, students: [first, second] } = await importDuty(source)
    const initial = payDuty(classId, dutyCutover)
    const receipt = await commitOperation(client, initial)
    const ordered = [first, second].sort()
    expect(receipt.result).toMatchObject({
      paid: ordered.map(student_id => ({ student_id, date: dutyCutover, amount: job.salary })),
      skipped: [],
    })
    expect(receipt.result.transactions).toHaveLength(2)
    expect(receipt.result.effects_added).toMatchObject(receipt.result.transactions.map(root_transaction_id => ({
      event: 'duty_pay', subject_key: dutyCutover, root_transaction_id,
    })))
    const before = await classSnapshot(client, classId, { ignoreClassSequence: true })
    const replay = payDuty(classId, dutyCutover)
    expect(replay.op_id).not.toBe(initial.op_id)
    expect(await commitOperation(client, replay)).toMatchObject({ changes: [], result: {
      noop: true, paid: [], transactions: [], effects_added: [],
      skipped: ordered.map(student_id => ({ student_id, date: dutyCutover, reason: 'already_paid' })),
    } })
    expect(await classSnapshot(client, classId, { ignoreClassSequence: true })).toBe(before)
  })

  it('同日舊薪資交易入既有帳本且沒有新版效果，OP-30 仍可發放', async () => {
    const { client } = database()
    const source = dutySource()
    const [job] = source.data.settings.jobs
    const [student] = source.data.students
    source.data.settings.dailyDuty = { date: dutyCutover, studentIds: [student.id], paid: true }
    const reason = job.title + ' 薪資 (11/24)'
    student.bank = {
      balance: job.salary, totalEarned: job.salary,
      transactions: [{ id: 'legacy-duty-pay-fixture', amount: job.salary, date: dutyCutover, reason }],
    }
    const { classId, students: [studentId] } = await importDuty(source)
    const ledger = `
      SELECT origin, reason, amount FROM ppt.transactions WHERE class_id = $1 AND student_id = $2 ORDER BY origin
    `
    expect((await owner.query(ledger, [classId, studentId])).rows).toEqual([
      { origin: 'migration', reason, amount: String(job.salary) },
    ])
    expect((await owner.query('SELECT 1 FROM ppt.effects WHERE class_id = $1', [classId])).rows).toEqual([])
    const receipt = await commitOperation(client, payDuty(classId, dutyCutover))
    expect(receipt.result).toMatchObject({ skipped: [], paid: [{ student_id: studentId, amount: job.salary }] })
    expect((await owner.query(ledger, [classId, studentId])).rows.map(row => row.origin)).toEqual(['migration', 'op'])
  })

  it('封存班切換日 OP-30 回 CLASS_ARCHIVED', async () => {
    const { classId } = await importDuty(dutySource(), 'archived')
    await expectPayrollRejection(database().client, payDuty(classId, dutyCutover), 'CLASS_ARCHIVED')
  })

  it('OP-35、OP-37、OP-43、OP-36 沿用匯入版本，停用保留指派且清空值日職務', async () => {
    const { client } = database()
    const { classId, jobs: [duty, job], students: [first, second] } = await importDuty(dutySource())
    const saved = await commitOperation(client, saveJob(classId, {
      job_id: job, title: '【虛構新職稱】', salary: 81, cycle: 'weekly',
    }, { rev: 1 }))
    expect(saved.changes).toMatchObject([{ prev_rev: 1, rev: 2 }])
    const assigned = await commitOperation(client, assignJob(classId, job, [second, first], { rev: 2 }))
    expect(assigned.changes).toMatchObject([{ prev_rev: 2, rev: 3 }])
    const setting = await commitOperation(client, setSetting(classId, 'dutyJobId', job, { rev: 1 }))
    expect(setting.changes).toMatchObject([{ prev_rev: 1, rev: 2, prev_value: { value: duty }, value: { value: job } }])
    const retired = await commitOperation(client, retireJob(classId, job, { rev: 3 }))
    expect(retired.changes).toMatchObject([
      { entity: 'job', prev_rev: 3, rev: 4 },
      { entity: 'setting', prev_rev: 2, rev: 3, value: { value: null } },
    ])
    expect((await owner.query(`
      SELECT title, salary, disabled, assignee_ids FROM ppt.jobs WHERE class_id = $1 AND job_id = $2
    `, [classId, job])).rows).toEqual([{
      title: '【虛構新職稱】', salary: '81', disabled: true, assignee_ids: [second, first],
    }])
    expect((await owner.query(`
      SELECT jsonb_typeof(value) AS type, rev FROM ppt.settings_entries WHERE class_id = $1 AND key = 'dutyJobId'
    `, [classId])).rows).toEqual([{ type: 'null', rev: 3 }])
  })
})
