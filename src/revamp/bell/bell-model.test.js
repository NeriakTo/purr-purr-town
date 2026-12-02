import { describe, expect, it } from 'vitest'
import { buildPlaza } from '../plaza/plaza-model.js'
import { SEVEN_DAYS_MS, syncBanners, syncIndicator } from '../status/sync-rules.js'
import { EMPTY_SYNC_SUMMARY, summarizeSync } from '../status/sync-summary.js'

const now = 10 * 24 * 60 * 60 * 1000
const summaryOf = (overrides = {}) => ({ ...EMPTY_SYNC_SUMMARY, ...overrides })
const samples = [
  ['offline', { offline: true }, '離線', '離線中'],
  ['login', { login: true }, '請登入', '登入已到期'],
  ['pause', { pause: true }, '同步暫停', '同步暫停'],
  ['stuck', { stuck: 4 }, '卡住 4', '有待送放超過 7 天'],
  ['issue', { issues: 3 }, '要處理 3', '有 3 則需要處理'],
  ['q', { q: 2 }, '待送 2', '有待送放超過 7 天'],
  ['ok', {}, '已同步', undefined],
  ['q', { q: 100 }, '待送 100', '有待送放超過 7 天'],
]

describe('工作與地圖共用同步摘要', () => {
  it.each(samples)('%s 的同步文字及橫幅保持一致', (kind, input, label, title) => {
    const summary = summaryOf({ oldestCreatedAt: now - SEVEN_DAYS_MS - 1, ...input })
    expect(syncIndicator(summary)).toMatchObject({ kind, label })
    expect(syncBanners(summary, now)[0]?.title).toBe(title)
    expect(syncBanners(summaryOf(), now)).toEqual([])
  })

  it('多個原因並存時依原順序只顯示目前一項', () => {
    const flags = { offline: true, login: true, pause: true, stuck: 3, issues: 2, q: 100 }
    for (const [flag, kind] of [['offline', 'offline'], ['login', 'login'], ['pause', 'pause'],
      ['stuck', 'stuck'], ['issues', 'issue'], ['q', 'q']]) {
      expect(syncIndicator(summaryOf(flags)).kind).toBe(kind)
      delete flags[flag]
    }
    expect(syncIndicator(summaryOf(flags)).kind).toBe('ok')
  })

  it.each([0, 1, 2, 99, 100])('%i 筆待送顯示實數', q => {
    expect(syncIndicator(summaryOf({ q })).label).toBe(q ? '待送 ' + q : '已同步')
  })

  it('七筆正式點收各留待送標記，已完成數可逐人核對', () => {
    const date = '2026-11-15'
    const task_id = '測試作業'
    const rows = [{ entity: 'task', key: { task_id }, value: { due_on: date } }]
    for (let index = 1; index <= 7; index++) {
      const student_id = String(index)
      rows.push({ entity: 'student', key: { student_id },
        value: { name: '測試' + index, seat_number: index, enrollment_status: 'enrolled' } },
      { entity: 'submission', key: { task_id, student_id },
        value: { status: 'on_time', assignment_active: true }, pendingOperations: [{ op_id: '點收' + index }] })
    }
    const result = buildPlaza({ rows, date })
    expect(result.counts.allDone).toBe(7)
    expect(result.unassigned.filter(card => card.markers.pending)).toHaveLength(7)
  })

  it('離線、到期或退避不會被算成手動暫停', () => {
    const operation = { status: 'queued', client_seq: 1, createdAt: now - 1, nextAttemptAt: now + 100, lastCode: 'RESPONSE_LOST' }
    const options = { operations: [operation], needsAttention: [], sessionState: 'expired', now }
    expect(summarizeSync(options)).toMatchObject({ offline: true, login: true, pause: false, stuck: 1 })
    expect(summarizeSync({ ...options, operations: [{ ...operation, status: 'paused' }] }).pause).toBe(true)
  })

  it('待送嚴格超過七天才有橫幅', () => {
    const options = { q: 2, oldestCreatedAt: now - SEVEN_DAYS_MS }
    expect(syncBanners(summaryOf(options), now)).toEqual([])
    expect(syncBanners(summaryOf(options), now + 1)).toMatchObject([{ kind: 'old' }])
  })
})
