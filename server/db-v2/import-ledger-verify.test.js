import { beforeAll, expect, it } from 'vitest'
import { importConvertedClass } from './import/index.js'
import { verifyImportedClass } from './import/verify.js'
import { convertForImport, importOptions } from './test-support/import-fixtures.js'
import { ledgerSource } from './test-support/import-ledger-fixtures.js'
import { connectAsRole } from './test-support/roles.js'
import { describeDatabase, useTestDatabase } from './test-support/suite.js'
import { addLegacyTransaction } from './test-support/transactions.js'

describeDatabase('核對匯入點數交易', () => {
  const database = useTestDatabase()
  let owner
  beforeAll(async () => {
    owner = await connectAsRole(database(), 'ppt_owner')
  })

  async function importLedger() {
    const converted = convertForImport(ledgerSource())
    const result = await importConvertedClass(owner, converted, importOptions)
    expect(result.status).toBe('imported')
    return { converted, classId: result.class_id }
  }

  it('核對一致並計入每筆匯入交易', async () => {
    const { converted } = await importLedger()
    expect(await verifyImportedClass(owner, converted, importOptions)).toMatchObject({
      ok: true, checked: { transactions: converted.rows.transactions.length }, mismatches: [],
    })
  })

  it('預期交易的理由不同時只回報理由差異', async () => {
    const { converted } = await importLedger()
    const expected = structuredClone(converted)
    const [transaction] = expected.rows.transactions
    transaction.reason = '【虛構不同理由】'
    const verification = await verifyImportedClass(owner, expected, importOptions)
    expect(verification.ok).toBe(false)
    expect(verification.mismatches).toEqual([{
      table: 'transactions', key: { transaction_id: transaction.id }, field: 'reason', kind: 'different',
    }])
  })

  it('預期多一筆根交易時只回報少列', async () => {
    const { converted } = await importLedger()
    const expected = structuredClone(converted)
    const [root] = expected.rows.transactions
    const id = '0'.repeat(64)
    expected.rows.transactions.push({ ...root, id, amount: 0, earned_delta: 0 })
    const verification = await verifyImportedClass(owner, expected, importOptions)
    expect(verification.ok).toBe(false)
    expect(verification.mismatches).toEqual([{
      table: 'transactions', key: { transaction_id: id }, field: null, kind: 'missing',
    }])
  })

  it('資料庫多一筆交易時只回報多列', async () => {
    const { converted, classId } = await importLedger()
    const [student] = converted.rows.students
    const id = await addLegacyTransaction(owner, { classId, studentId: student.id }, { reason: '【虛構理由】' })
    const verification = await verifyImportedClass(owner, converted, importOptions)
    expect(verification.ok).toBe(false)
    expect(verification.mismatches).toEqual([{
      table: 'transactions', key: { transaction_id: id }, field: null, kind: 'extra',
    }])
  })

  it('紐約連線核對交易時間仍一致', async () => {
    const { converted } = await importLedger()
    const client = await connectAsRole(database(), 'ppt_owner')
    await client.query("SET TIME ZONE 'America/New_York'")
    expect(await verifyImportedClass(client, converted, importOptions)).toMatchObject({
      ok: true, checked: { transactions: converted.rows.transactions.length }, mismatches: [],
    })
  })
})
