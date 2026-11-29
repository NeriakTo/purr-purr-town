import { expect, it } from 'vitest'
import { authorizeAgent } from './test-support/agent.js'
import { readAgentView, revokeViewAuthorization, withViewRole } from './test-support/agent-views.js'
import { addClass, submit } from './test-support/operations.js'
import { setSetting } from './test-support/settings.js'
import { describeDatabase, useTestDatabase } from './test-support/suite.js'

async function saveSettings(web, classId, settings) {
  for (const [key, value] of Object.entries(settings)) {
    expect(await submit(web, setSetting(classId, key, value)), key).toMatchObject({
      status: 'committed', code: 'OK',
    })
  }
}

describeDatabase('班級設定的讀取投影', () => {
  const database = useTestDatabase()

  it('只供已授權班級讀取四種設定與指定欄位，撤權後立即移除', async () => {
    const db = database()
    const { client } = db
    const { classId } = await addClass(client)
    const hidden = await addClass(client)
    const agentLimits = {
      max_students_per_call: 1, max_students_per_10min: 10, max_points_per_tx: 200,
      max_points_per_student_per_day: 300, max_pending_held: 5,
    }
    const extra = '附加欄位記號甲'
    const currency = {
      base: { name: '測試幣', icon: '測試圖示' },
      tier1: { name: '測試幣一', rate: 100, icon: null },
      tier2: { rate: 200 },
    }
    const semesterPeriods = { midterm: { start: '2026-09-01', end: null }, final: { end: '2027-01-20' } }
    const expected = { agentLimits, currency, currentSemester: '115-1', semesterPeriods }

    await authorizeAgent(client, classId)
    await withViewRole(db, 'ppt_web', async web => {
      await saveSettings(web, classId, {
        ...expected,
        currency: {
          ...currency,
          base: { ...currency.base, rate: 1, extra },
          tier1: { ...currency.tier1, extra },
          tier2: { ...currency.tier2, name: { extra } },
          extra: { name: extra, icon: extra, rate: 1 },
        },
        semesterPeriods: {
          midterm: { ...semesterPeriods.midterm, extra },
          final: { ...semesterPeriods.final, extra },
          [extra]: { start: '2026-09-01', end: '2027-01-20' },
        },
        taskTypes: [extra],
      })
      await saveSettings(web, hidden.classId, { currentSemester: '115-2' })
    })

    await withViewRole(db, 'ppt_agent', async agent => {
      const { rows } = await agent.query('SELECT * FROM ppt_agent.class_settings ORDER BY key')
      expect(rows).toEqual(Object.entries(expected).map(([key, value]) => ({ class_id: classId, key, value })))
      await revokeViewAuthorization(client, classId)
      expect((await agent.query('SELECT * FROM ppt_agent.class_settings')).rows).toEqual([])
    })
  })

  it('保留明傳的 JSON 空值與空物件，缺少的設定及欄位維持缺省', async () => {
    const db = database()
    const { classId } = await addClass(db.client)
    await authorizeAgent(db.client, classId)

    await withViewRole(db, 'ppt_agent', async agent => {
      expect(await readAgentView(agent, 'class_settings', classId)).toEqual([])
      await withViewRole(db, 'ppt_web', web => saveSettings(web, classId, {
        currentSemester: null,
        semesterPeriods: { midterm: {} },
      }))
      expect(await readAgentView(agent, 'class_settings', classId)).toEqual(expect.arrayContaining([
        { class_id: classId, key: 'currentSemester', value: null },
        { class_id: classId, key: 'semesterPeriods', value: { midterm: {} } },
      ]))
      const { rows } = await agent.query(`
        SELECT key, jsonb_typeof(value) AS type FROM ppt_agent.class_settings WHERE class_id = $1 ORDER BY key
      `, [classId])
      expect(rows).toEqual([{ key: 'currentSemester', type: 'null' }, { key: 'semesterPeriods', type: 'object' }])
    })
  })
})
