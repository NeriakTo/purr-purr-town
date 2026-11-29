import { expect, it } from 'vitest'
import { authorizeAgent } from './test-support/agent.js'
import {
  maskedColumns, readAgentView, setViewStudentNames, withViewRole,
} from './test-support/agent-views.js'
import { createRound } from './test-support/correction-rounds.js'
import { addClass } from './test-support/operations.js'
import { commitOperation, createTask } from './test-support/schoolwork.js'
import { describeDatabase, useTestDatabase } from './test-support/suite.js'

async function addTextClass(client) {
  const fixture = await addClass(client, { students: ['enrolled', 'enrolled', 'transferred', 'archived'] })
  await setViewStudentNames(client, fixture)
  await authorizeAgent(client, fixture.classId)
  return fixture
}

async function addTitledTask(client, classId, title) {
  const task = createTask(classId, { title })
  await commitOperation(client, task)
  return task.payload.task_id
}

async function readTaskTitle(database, classId, taskId) {
  return withViewRole(database, 'ppt_agent', async (agent) => {
    const rows = await readAgentView(agent, 'tasks', classId)
    return rows.find(row => row.task_id === taskId)?.title
  })
}

describeDatabase('檢視表原樣保留來源文字', () => {
  const database = useTestDatabase()

  it('作業標題與老師的訂正備註保留完整姓名和簡稱', async () => {
    const { client } = database()
    const { classId, studentId } = await addTextClass(client)
    const text = '測試01與02'
    const taskId = await addTitledTask(client, classId, text)
    const { correctionId } = await createRound(client, { classId, taskId, studentId }, { note: text })
    expect(await readTaskTitle(database(), classId, taskId)).toBe(text)
    await withViewRole(database(), 'ppt_agent', async (agent) => {
      const rows = await readAgentView(agent, 'corrections', classId)
      expect(rows.find(row => row.correction_id === correctionId)?.note).toBe(text)
    })
  })

  it('作業標題保留半形、全形、定位字元及四字姓名末兩字', async () => {
    const { client } = database()
    const { classId } = await addTextClass(client)
    const text = 'Page 12｜測 試01｜測　試01｜測\t試01｜03'
    const taskId = await addTitledTask(client, classId, text)
    expect(await readTaskTitle(database(), classId, taskId)).toBe(text)
  })

  const columns = Object.values(maskedColumns).flatMap(columnsByName => Object.values(columnsByName))
  for (const { view, column, write, match } of columns) {
    it(`${view}.${column} 以來源操作寫入後保留原文`, async () => {
      const { client } = database()
      const fixture = await addTextClass(client)
      const text = '測試01交件'
      await write(client, fixture, text)
      await withViewRole(database(), 'ppt_agent', async (agent) => {
        const rows = await readAgentView(agent, view, fixture.classId)
        expect(rows).toContainEqual(expect.objectContaining({ ...match, [column]: text }))
      })
    })
  }

  it('作業標題保留已轉出與封存學生的姓名', async () => {
    const { client } = database()
    const { classId } = await addTextClass(client)
    const text = '測試03、測試04'
    const taskId = await addTitledTask(client, classId, text)
    expect(await readTaskTitle(database(), classId, taskId)).toBe(text)
  })

  it('作業標題保留本班同名者及別班獨有姓名', async () => {
    const { client } = database()
    const { classId } = await addTextClass(client)
    const other = await addClass(client, { students: ['enrolled', 'enrolled', 'enrolled'] })
    await setViewStudentNames(client, other, ['測試05', '測試01', '測試06'])
    await authorizeAgent(client, other.classId)
    const text = '測試01、測試05'
    const taskId = await addTitledTask(client, classId, text)
    expect(await readTaskTitle(database(), classId, taskId)).toBe(text)
  })

  it('作業標題原樣保留預設村民名稱及其簡稱', async () => {
    const { client } = database()
    const fixture = await addClass(client, { students: ['enrolled', 'enrolled', 'enrolled'] })
    const { classId } = fixture
    await setViewStudentNames(client, { classId, studentIds: [fixture.studentId] }, ['測試01'])
    await authorizeAgent(client, classId)
    const text = '測試01、村民、3號村民'
    const taskId = await addTitledTask(client, classId, text)
    expect(await readTaskTitle(database(), classId, taskId)).toBe(text)
  })
})
