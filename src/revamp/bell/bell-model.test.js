import { describe, expect, it } from 'vitest'
import { buildBellModel } from './bell-model.js'

const scope = { accountId: 'teacher', classId: 'room' }
const otherScope = { ...scope, classId: 'other' }
const now = 10 * 24 * 60 * 60 * 1000
const week = 7 * 24 * 60 * 60 * 1000
const operation = (status, age = 0, owner = scope) => ({ ...owner, status, createdAt: now - age })
const changed = { id: 'change', kind: 'changed', studentId: '08', name: '測試08' }
const replaced = { id: 'replace', kind: 'replaced', studentId: '03', name: '測試03' }
const model = inputs => buildBellModel(scope, { now, ...inputs })

const samples = [
  ['changed', { checkin: [changed] }, '測試08 被別處改成請假，標記已取消', '看這張卡', 1],
  ['replaced', { checkin: [replaced] }, '測試03 原本有學生的提議，已由你取代', '看這張卡', 1],
  ['attention', { issues: 3 }, '有 3 則沒有送成，要你決定', '去處理', 3],
  ['student', { student: 2 }, '學生點收 2 則等你確認', '去確認', 2],
  ['deferred', { deferred: 2 }, '小野有 2 批等你確認', '去確認', 2],
  ['login', { login: true }, '登入到期，待送的先留在這台裝置', '重新登入', 1],
  ['pause', { operations: [operation('paused'), operation('paused')] }, '同步暫停，卡在 2 筆', '去處理', 1],
  ['aged', { operations: [operation('queued', week + 1)] }, '有 1 筆放了超過 7 天還沒送出', '去處理', 1],
]

describe('鈴鐺件數與通知列', () => {
  it.each(samples)('%s 使用核定文字、真實件數與去處，來源移除立即撤列', (kind, input, text, action, total) => {
    expect(model(input)).toMatchObject({ total, rows: [{ kind, text, action }] })
    expect(model({}).rows).toEqual([])
  })

  it('固定八類順序並各自加總', () => {
    const result = model({
      checkin: [replaced, changed], issues: 3, student: 2, deferred: 2, login: true,
      operations: [operation('paused', week + 1)],
    })
    expect(result.rows.map(row => row.kind)).toEqual(samples.map(([kind]) => kind))
    expect(result.total).toBe(12)
    expect(result.badge).toBe('12')
  })

  it.each([[0, null], [1, '1'], [2, '2'], [99, '99'], [100, '99+']])('依真實件數 %i 顯示徽章 %s', (student, badge) => {
    expect(model({ student })).toMatchObject({ total: student, badge })
  })

  it('兩種點收合用前四位加超額列，保留真實總件數', () => {
    const checkin = [changed, replaced, ...Array.from({ length: 5 }, (_, index) => ({
      ...replaced, id: 'replace-' + index, studentId: String(10 + index),
    }))]
    expect(model({ checkin })).toMatchObject({
      total: 7, badge: '7',
      rows: [{ kind: 'changed' }, { kind: 'replaced' }, { kind: 'replaced' }, { kind: 'replaced' }, { kind: 'overflow', text: '還有 3 人' }],
    })
    expect(model({ checkin: checkin.slice(0, 5) }).rows.at(-1).kind).toBe('replaced')
  })

  it('純離線、一般待送及到期或自動退避造成卡住都沒有暫停列', () => {
    const operations = [{ ...operation('queued'), lastCode: 'AUTH_EXPIRED' },
      { ...operation('queued'), nextAttemptAt: now + 1000, lastCode: 'RESPONSE_LOST' }]
    expect(model({ offline: true, stuck: 2, operations }).total).toBe(0)
    expect(model({ offline: true, login: true, stuck: 2, operations })).toMatchObject({
      total: 1, rows: [{ kind: 'login', disabled: true, hint: '連線後可以重新登入' }],
    })
    expect(model({ login: true }).rows[0].disabled).toBe(false)
  })

  it('逾期嚴格大於七天，暫停和逾期只計本班', () => {
    const result = model({ operations: [
      operation('queued', week), operation('queued', week + 1),
      operation('paused', 0, otherScope), operation('paused', week + 1, { ...scope, accountId: 'other' }),
    ] })
    expect(result).toMatchObject({ total: 1, rows: [{ kind: 'aged', text: samples[7][2] }] })
  })
})
