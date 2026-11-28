import { beforeAll, expect, it } from 'vitest'
import { importConvertedClass, verifyImportedClass } from './import/index.js'
import { convertDuty, dutyCutover, dutySource, previousDutyDay } from './test-support/import-duty-fixtures.js'
import { importOptions } from './test-support/import-fixtures.js'
import { connectAsRole } from './test-support/roles.js'
import { describeDatabase, useTestDatabase } from './test-support/suite.js'

describeDatabase('職務、值日與設定核對', () => {
  const database = useTestDatabase()
  let owner
  beforeAll(async () => {
    owner = await connectAsRole(database(), 'ppt_owner')
  })

  async function importDuty(source = dutySource()) {
    const converted = convertDuty(source)
    const result = await importConvertedClass(owner, converted, importOptions)
    expect(result.status).toBe('imported')
    return { converted, classId: result.class_id, counts: result.counts }
  }

  it('以完整主鍵核對職務薪資、名單順序及新版職務 ID', async () => {
    const { converted, classId, counts } = await importDuty()
    expect(await verifyImportedClass(owner, converted, importOptions)).toEqual({
      ok: true, checked: counts, mismatches: [],
    })
    const [firstJob, secondJob] = converted.rows.jobs.map(row => row.id)
    const [first, second] = converted.rows.students.map(row => row.id)
    await owner.query('UPDATE ppt.jobs SET salary = 37.00 WHERE class_id = $1 AND job_id = $2', [classId, firstJob])
    expect(await verifyImportedClass(owner, converted, importOptions)).toMatchObject({ ok: true })
    await owner.query('UPDATE ppt.jobs SET salary = 38 WHERE class_id = $1 AND job_id = $2', [classId, firstJob])
    await owner.query('DELETE FROM ppt.jobs WHERE class_id = $1 AND job_id = $2', [classId, secondJob])
    await owner.query(`
      INSERT INTO ppt.jobs (class_id, job_id, title, salary, cycle) VALUES ($1, 'extra-job', '補入職務', 1, 'once')
    `, [classId])
    await owner.query('UPDATE ppt.daily_duties SET student_ids = $2 WHERE class_id = $1', [classId, JSON.stringify([first, second])])
    await owner.query(`
      INSERT INTO ppt.daily_duties (class_id, duty_date, student_ids) VALUES ($1, $2, '[]')
    `, [classId, previousDutyDay])
    await owner.query(`
      UPDATE ppt.settings_entries SET value = 'null' WHERE class_id = $1 AND key = 'dutyJobId'
    `, [classId])

    const verification = await verifyImportedClass(owner, converted, importOptions)
    const jobKey = job_id => ({ class_id: classId, job_id })
    const dutyKey = duty_date => ({ class_id: classId, duty_date })
    const mismatch = (table, key, kind, field = null) => ({ table, key, kind, field })
    expect(verification.ok).toBe(false)
    expect(verification.mismatches).toHaveLength(6)
    expect(verification.mismatches).toEqual(expect.arrayContaining([
      mismatch('jobs', jobKey(firstJob), 'different', 'salary'),
      mismatch('jobs', jobKey(secondJob), 'missing'),
      mismatch('jobs', jobKey('extra-job'), 'extra'),
      mismatch('daily_duties', dutyKey(dutyCutover), 'different', 'student_ids'),
      mismatch('daily_duties', dutyKey(previousDutyDay), 'extra'),
      mismatch('settings_entries', { class_id: classId, key: 'dutyJobId' }, 'different', 'value'),
    ]))
    await owner.query('DELETE FROM ppt.daily_duties WHERE class_id = $1 AND duty_date = $2', [classId, dutyCutover])
    expect((await verifyImportedClass(owner, converted, importOptions)).mismatches).toContainEqual(
      mismatch('daily_duties', dutyKey(dutyCutover), 'missing'),
    )
  })

  it('核對區分值日職務的 JSON null、少列及多列', async () => {
    const source = dutySource()
    source.data.settings.dutyJobId = null
    const { converted, classId, counts } = await importDuty(source)
    const key = { class_id: classId, key: 'dutyJobId' }
    expect(await verifyImportedClass(owner, converted, importOptions)).toEqual({ ok: true, checked: counts, mismatches: [] })
    await owner.query("DELETE FROM ppt.settings_entries WHERE class_id = $1 AND key = 'dutyJobId'", [classId])
    expect((await verifyImportedClass(owner, converted, importOptions)).mismatches).toEqual([
      { table: 'settings_entries', key, kind: 'missing', field: null },
    ])

    delete source.data.settings.dutyJobId
    const withoutSetting = await importDuty({ ...source, classId: 'extra-setting-fixture', data: { ...source.data, classId: 'extra-setting-fixture' } })
    await owner.query("INSERT INTO ppt.settings_entries (class_id, key, value) VALUES ($1, 'dutyJobId', 'null')", [withoutSetting.classId])
    expect((await verifyImportedClass(owner, withoutSetting.converted, importOptions)).mismatches).toEqual([
      { table: 'settings_entries', key: { ...key, class_id: withoutSetting.classId }, kind: 'extra', field: null },
    ])
  })
})
