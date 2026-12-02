import { readdir, readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { expect, test } from 'vitest'
import { assertAccountTotals, assertInactiveSubmissionsHaveNoDeductions, classSnapshot } from './test-support/checks.js'
import { changeRound, confirmedEvent, createRound, returnRound, setupCorrectionTask } from './test-support/correction-rounds.js'
import { openTestDatabase } from './test-support/database.js'
import { commitOperation } from './test-support/schoolwork.js'
import { assignTask, saveEventRule } from './test-support/submission-flow.js'
import { describeDatabase, useTestDatabase } from './test-support/suite.js'

const directory = new URL('./sql/', import.meta.url)
const upgradeFile = '999-correction-redo.sql'

async function installPrevious(client) {
  const files = await readdir(directory)
  for (const name of files.filter(name => name.endsWith('.sql') && name < upgradeFile).sort()) {
    await client.query(await readFile(new URL(name, directory), 'utf8'))
  }
}

async function guard(client) {
  const { rows: [row] } = await client.query(`
    SELECT pg_get_functiondef(oid) AS definition, proacl::text AS acl
    FROM pg_proc WHERE oid = 'ppt.check_correction_round_redo(jsonb,jsonb)'::regprocedure
  `)
  return row
}

describeDatabase('訂正退回增量 SQL', () => {
  const fresh = useTestDatabase()
  test('既有資料、班級序號與重送收據保留，升級後守衛與冷裝相同', async () => {
    const previous = await openTestDatabase(undefined, installPrevious)
    try {
      const { client } = previous
      const returned = await createRound(client, await setupCorrectionTask(client))
      await returnRound(client, returned)
      const confirmed = await createRound(client, await assignTask(client, returned))
      await saveEventRule(client, returned.classId, confirmedEvent, 7)
      const confirm = changeRound(confirmed, 'confirm', { rev: 1 })
      const saved = await commitOperation(client, confirm)
      const redo = await createRound(client, await assignTask(client, returned))
      await returnRound(client, redo)
      const nextId = randomUUID()
      await commitOperation(client, changeRound(redo, 'redo', { rev: 2 }, { next_correction_id: nextId }))
      await commitOperation(client, changeRound({ ...redo, correctionId: nextId }, 'cancel', { rev: 1 },
        { reverse_effects: false }))
      const before = await classSnapshot(client, confirmed.classId)
      const migration = await readFile(new URL(upgradeFile, directory), 'utf8')
      await client.query('SET ROLE ppt_owner')
      await client.query(migration)
      await client.query('RESET ROLE')
      expect(await classSnapshot(client, confirmed.classId)).toEqual(before)
      expect(await commitOperation(client, confirm)).toEqual({ ...saved, replayed: true })
      expect(await guard(client)).toEqual(await guard(fresh().client))
      const receipt = await commitOperation(client, changeRound(confirmed, 'redo', { rev: 2 },
        { next_correction_id: randomUUID(), next_due_on: null }))
      expect(receipt.changes).toHaveLength(2)
      await assertAccountTotals(client)
      await assertInactiveSubmissionsHaveNoDeductions(client)
    } finally {
      await previous.close()
    }
  }, 15000)
})
