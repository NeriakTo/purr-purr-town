import { expect, it, vi } from 'vitest'
import { runImportCli } from './import/cli.js'
import { convertForImport, importDecisions, importOptions, importStudent } from './test-support/import-fixtures.js'
import { ledgerSource } from './test-support/import-ledger-fixtures.js'
import { describeDatabase, useTestDatabase } from './test-support/suite.js'

const marker = '【虛構標記甲】'

function markedLedgerSource() {
  const source = ledgerSource()
  const { transactions } = source.data.students[0].bank
  Object.assign(transactions[6], { id: marker, reason: marker })
  transactions.push({
    id: '測試08', amount: 0, date: '2026-08-05',
    reason: marker + '字'.repeat(101 - [...marker].length),
  })
  return source
}

describeDatabase('匯入交易的命令列摘要', () => {
  const database = useTestDatabase()

  async function run(source) {
    const args = [
      '<來源檔>', '--database', database().name, '--teacher-id', importOptions.teacherId,
      '--class-status', importOptions.classStatus, '--decisions', JSON.stringify(importDecisions),
    ]
    const stdout = { write: vi.fn() }
    const stderr = { write: vi.fn() }
    const code = await runImportCli(args, {
      readSource: async () => source,
      openConnection: async () => ({ client: await database().connect(), close() {} }),
      stdout, stderr,
    })
    const output = stdout.write.mock.calls.map(([value]) => value).join('')
    const errors = stderr.write.mock.calls.map(([value]) => value).join('')
    expect(output).not.toContain(marker)
    expect(errors).not.toContain(marker)
    expect(stdout.write).toHaveBeenCalledTimes(1)
    expect(errors).toBe('')
    return { code, summary: JSON.parse(output) }
  }

  it('匯入成功時輸出交易筆數與提示計數，隱去理由與舊編號', async () => {
    const source = markedLedgerSource()
    const { rows } = convertForImport(source)
    const { code, summary } = await run(source)
    expect(code).toBe(0)
    expect(summary).toMatchObject({
      status: 'imported',
      counts: { transactions: rows.transactions.length },
      notice_counts: { TRANSACTION_REASON_TOO_LONG: 1 },
      verification: { ok: true, checked: { transactions: rows.transactions.length } },
    })
  })

  it('座號重複遭拒時輸出錯誤與提示計數，隱去交易原值', async () => {
    const source = markedLedgerSource()
    source.data.students.push(importStudent('001'))
    const { code, summary } = await run(source)
    expect(code).toBe(1)
    expect(summary).toMatchObject({
      status: 'rejected', counts: {}, verification: null,
      error_counts: { DUPLICATE_SEAT_NUMBER: 1 },
      notice_counts: { TRANSACTION_REASON_TOO_LONG: 1 },
    })
  })
})
