import { describe, expect, it } from 'vitest'
import { passbookModel, passbookPeriod } from '../passport/passbook-model.js'
import { wealthConversion, wealthModel, wealthRanking } from './wealth-model.js'

const mid = '2026-10-31T16:00:00Z'
const final = '2026-11-15T16:00:00Z'
const endOfFinal = '2026-11-30T15:59:59Z'
const student = number => ({ entity: 'student', key: { student_id: String(number) },
  value: { seat_number: number, name: `測試0${number}` } })
const confirmed = [student(3), student(2), student(1), {
  entity: 'setting', key: { key: 'semesterPeriods' }, value: { value: {
    midterm: { start: '2026-11-01', end: '2026-11-01' },
    final: { start: '2026-11-16', end: '2026-11-30' },
  } },
}]
const tx = (id, amount, effective_at = mid, extra) => ({
  transaction_id: String(id), class_seq: id, student_id: '1', kind: 'adjust',
  amount, earned_delta: amount, occurred_at: effective_at, effective_at, ...extra,
})
const model = transactions => wealthModel({ rows: confirmed, transactions, ledgerReady: true })
const earned = transactions => model(transactions).students.find(row => row.id === '1').earned

describe('財富榜', () => {
  it('同分同名次，下一名跳號，同分按座號', () => {
    const { students } = model([tx(1, 30), tx(2, 30, mid, { student_id: '2' }), tx(3, 20, mid, { student_id: '3' })])
    expect(wealthRanking(students, 'all').rows.map(row => [row.rank, row.number])).toEqual([[1, 1], [1, 2], [3, 3]])
  })

  it('以臺灣日期包含首尾日，保留小數與負數', () => {
    expect(earned([
      tx(1, 1, '2026-10-31T15:59:59Z'), tx(2, 0.1), tx(3, 0.2),
      tx(4, 7, final), tx(5, -3, endOfFinal), tx(6, 10, '2026-11-30T16:00:00Z'),
    ])).toEqual({ all: 15.3, midterm: 0.3, final: 4 })
  })

  it('購買與使用道具的流水不計加分', () => {
    expect(earned([
      tx(1, 80), tx(2, -30, mid, { kind: 'shop_purchase', earned_delta: 0 }),
      tx(3, 0, final, { kind: 'item_use', earned_delta: 0 }),
    ])).toEqual({ all: 80, midterm: 80, final: 0 })
  })

  it('作廢並沖回的有效點數為零', () => {
    expect(earned([
      tx(1, 50, mid, { kind: 'rule_auto' }), tx(2, -10, mid, { kind: 'correction', root_transaction_id: '1' }),
      tx(3, -40, mid, { kind: 'reversal', root_transaction_id: '1', occurred_at: final }), tx(4, 20, final),
    ])).toEqual({ all: 20, midterm: 0, final: 20 })
  })

  it('跨期更正跟根交易的歸屬日', () => {
    expect(earned([
      tx(1, 100), tx(2, -30, mid, { kind: 'correction', root_transaction_id: '1', occurred_at: final }),
    ])).toEqual({ all: 70, midterm: 70, final: 0 })
  })

  it('商店消費第二次更正仍不計累計及期間', () => {
    expect(earned([
      tx(1, 100), tx(2, -30, mid, { kind: 'shop_purchase', earned_delta: 0 }),
      tx(3, 3, mid, { kind: 'correction', root_transaction_id: '2', earned_delta: 0 }),
      tx(4, 7, mid, { kind: 'correction', root_transaction_id: '2', corrected_transaction_id: '3', earned_delta: 0 }),
    ])).toEqual({ all: 100, midterm: 100, final: 0 })
  })

  it('期初調整只算累計，提交日落在期中也不算入期間', () => {
    expect(earned([
      tx(1, 20), tx(2, 50, null, { kind: 'migration_opening_adjustment', earned_delta: 35, occurred_at: mid }),
    ])).toEqual({ all: 55, midterm: 20, final: 0 })
  })

  it('各學生的兩期各自等於存摺，對帳樣本的各期都不超過累計', () => {
    const transactions = [
      tx(1, 40, mid, { kind: 'legacy_general', voided: true }),
      tx(2, 10, mid, { kind: 'correction', root_transaction_id: '1', occurred_at: final }),
      tx(3, 17, final), tx(4, 15, final, { student_id: '2' }), tx(5, 20, mid, { student_id: '3' }),
      tx(6, 8, null, { kind: 'migration_opening_adjustment', occurred_at: mid }),
    ]
    for (const row of model(transactions).students) {
      const book = passbookModel({ confirmed, transactions, operations: [], queue: [], state: {} },
        row.id, { current: [], history: [], balance: 0 })
      for (const period of ['midterm', 'final']) {
        expect(row.earned[period]).toBe(passbookPeriod(book, period).net)
        expect(row.earned[period]).toBeLessThanOrEqual(row.earned.all)
      }
    }
  })

  it('日期不成立的區間不開放；尚無流水可讀時使用已確認的帳戶累計', () => {
    const setting = { ...confirmed.at(-1), value: { value: {
      midterm: { start: '2026-02-30', end: '2026-03-01' },
      final: { start: '2026-11-16', end: '2026-11-16' },
    } } }
    const account = { entity: 'account', key: { student_id: '1' }, value: { balance: 3, total_earned: 10 } }
    const rows = [student(1), setting, account]
    expect(wealthModel({ rows, transactions: [], ledgerReady: true }).periods.map(row => row.key)).toEqual(['final'])
    const cached = wealthModel({ rows, transactions: [], ledgerReady: false })
    expect(cached.periods).toEqual([])
    expect(cached.students[0]).toMatchObject({ balance: 3, earned: { all: 10 } })
  })

  it('換算顯示貓餅乾與剩餘積分可換的小魚乾', () => {
    expect(wealthConversion(1560, model([]).currency)).toBe('1🍪 5🐟')
  })
})
