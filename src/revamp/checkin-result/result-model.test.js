import { describe, expect, it } from 'vitest'
import { buildCheckinResult, describeResultRow, planResultConfirmation } from './result-model.js'

const row = (seat, patch = {}) => ({
  seat, opId: `op-${seat}`, name: `樣本${seat}`, mark: 'on_time',
  original: { phase: 'committed', deduction: 0, reward: 0 }, estimatedDeduction: 0, ...patch,
})
const round = (rows, restored = false) => ({ rows, restored })
const undo = (phase, patch = {}) => describeResultRow(row(1, { undo: { phase, ...patch } }), { restored: true })
const original = (phase, patch = {}, restored = true) => describeResultRow(row(1, { original: { phase, ...patch } }), { restored })

describe('02b 復原每一步', () => {
  it('200：確認前各分類一次，明細與資料不變', () => {
    const data = round([row(1), row(2, { original: { phase: 'queued' } }), row(3, { original: { phase: 'rejected' } })])
    const before = structuredClone(data)
    expect(planResultConfirmation(buildCheckinResult(data))).toEqual({
      restore: ['op-1'], abandon: ['op-2'], uncommitted: ['op-3'],
    })
    expect(data).toEqual(before)
  })

  it('201：存入失敗時沿用原資料，仍顯示原本三組', () => {
    const saved = round([row(1)])
    const attempts = { kind: 'failed', round: saved }
    expect(buildCheckinResult(attempts.round)).toMatchObject({ restored: false, buckets: { established: 1, undone: 0 } })
    expect(attempts.round).toBe(saved)
  })

  it.each([
    ['202', 'queued', null, null], ['203', 'sending', '送出中', null],
    ['204', 'retry', '還沒送成，稍後自動再試', null], ['205', 'login', '等重新登入', null],
    ['205', 'paused', '同步暫停', null], ['206', 'blocked', '卡住', null],
  ])('%s：復原 %s 仍歸待送', (_line, phase, reason, path) => {
    expect(undo(phase, { estimatedDeduction: 20 })).toMatchObject({ label: '復原待送', group: 'pending', reason, path, deduction: 20, estimated: true })
  })

  it('207：放棄復原在途歸待送', () => {
    expect(undo('cancelling')).toMatchObject({ label: '放棄中，等伺服器回覆', group: 'pending' })
  })

  it('207、177：放棄復原成功只剩可再次復原的成立筆', () => {
    const model = buildCheckinResult(round([row(1, { undo: { phase: 'cancelled' } }), row(2, { undo: { phase: 'committed' } })], true))
    expect(model.rows[0].result.label).toBe('已成立')
    expect(planResultConfirmation(model)).toEqual({ restore: ['op-1'], abandon: [], uncommitted: [] })
  })

  it('207、208：放棄途中拿到成立收據，歸已復原並保留已知的 0 與提醒', () => {
    expect(undo('committed', { deduction: 0, reward: 0, warning: '這次沒有再退' }))
      .toMatchObject({ group: 'undone', label: '已復原', deduction: 0, reward: 0, reason: '這次沒有再退' })
  })

  it('209：衝突逐筆保留原因、分流及仍扣點數', () => {
    const model = buildCheckinResult(round([row(1, {
      original: { phase: 'committed', deduction: 55 },
      undo: { phase: 'conflict', reason: '繳交狀態後來被改過', blocked: { now: '補交' } },
    })], true))
    expect(model.rows[0].result).toMatchObject({ label: '撤不了', group: 'attention', path: 'blocked', reason: '繳交狀態後來被改過' })
    expect(model.remainingDeduction).toBe(55)
    expect(model.canOpenConfirm).toBe(false)
  })

  it.each(['要復原請先恢復這份作業', '請先把這位學生改回在學'])('210：%s，恢復後才顯示單筆再試', reason => {
    expect(undo('inactive', { reason })).toMatchObject({ label: '要先恢復', path: 'restore', reason, group: null })
    const model = buildCheckinResult(round([row(1, { undo: { phase: 'inactive', retryable: true } })], true))
    expect(model.rows[0].result.path).toBe('retry')
    expect(model.buckets.attention).toBe(1)
    expect(planResultConfirmation(model).restore).toEqual([])
    expect(planResultConfirmation(model, 'op-1').restore).toEqual(['op-1'])
  })

  it('211：已復原過算已復原，重讀證據獨立呈現', () => {
    expect(undo('already-undone')).toMatchObject({ label: '這一筆已經復原過', group: 'undone' })
    expect(undo('already-undone', { refreshed: true }).reason).toBe('已重新讀取')
  })

  it('212：原筆放棄中，離線時加原因', () => {
    expect(original('cancelling', { offline: true })).toMatchObject({
      label: '放棄中，等伺服器回覆', group: 'pending', reason: '連線後才會完成',
    })
  })

  it('213：放棄原筆成功，保留明細且無復原資格', () => {
    expect(original('cancelled')).toEqual({ state: 'cancelled', label: '已放棄，沒有送出', group: 'abandoned' })
  })

  it('214：放棄時收到原筆成立，自動復原歸待送', () => {
    expect(undo('queued', { automatic: true })).toMatchObject({
      label: '這一筆其實已經送到並成立', note: '已自動存一筆復原：復原待送', group: 'pending',
    })
  })

  it('215：放棄時收到原筆拒絕，不用復原並保留處理原因', () => {
    expect(original('rejected', { reason: '版本不符' })).toMatchObject({
      label: '沒送成', reason: '版本不符', group: 'failed', path: null, eligible: 'uncommitted',
    })
  })
})

describe('02b 3.4 結果與摘要', () => {
  it('只有有後續入口的列計入需要處理，拒絕與未定分開', () => {
    const rows = [
      row(1, { original: { phase: 'rejected', reason: '資料已更新' } }),
      row(2, { original: { phase: 'undecided' } }),
      row(3, { automatic: true, original: { phase: 'rejected', proposalConflict: true } }),
      row(4, { undo: { phase: 'conflict', blocked: { now: '補交' } } }),
      row(5, { undo: { phase: 'conflict', code: 'NOT_FOUND' } }),
      row(6, { undo: { phase: 'inactive', retryable: true } }),
      row(7, { undo: { phase: 'inactive', retryable: false } }),
    ]
    const result = buildCheckinResult(round(rows, true))
    expect(result.buckets).toMatchObject({ attention: 2, failed: 2 })
    expect(result.unconfirmed).toBe(1)
    expect(result.rows.filter(row => row.result.group === 'attention').map(row => row.result.path))
      .toEqual(['blocked', 'retry'])
    expect(result.rows.find(row => row.seat === 1).result)
      .toMatchObject({ label: '沒送成', group: 'failed', reason: '資料已更新', path: null })
    expect(result.rows.find(row => row.seat === 2).result)
      .toMatchObject({ label: '尚未確認', group: null })
    expect(result.rows.some(row => row.result.path === 'connection')).toBe(false)
  })

  it('165、167、171、191：三組、人數、預估、同輪逐筆與座號排序', () => {
    const model = buildCheckinResult(round([
      row(1, { mark: 'missing', original: { phase: 'committed', deduction: 20, reward: 7 } }),
      row(4, { mark: 'missing', estimatedDeduction: 30, original: { phase: 'queued' } }),
      row(3, { mark: 'on_time', original: { phase: 'rejected', handled: true } }),
      row(2, { mark: 'leave', original: { phase: 'rejected' } }),
      row(5, { mark: 'late', original: { phase: 'queued' } }),
    ]))
    expect(model).toMatchObject({ onTime: 1, missing: 2, buckets: { established: 1, pending: 2, attention: 0, failed: 2 }, deduction: 50, reward: 7, estimated: true })
    expect(model.rows.map(({ seat }) => seat)).toEqual([4, 5, 1, 2, 3])
  })

  it('165、194：定論後只加已成立實額；證據沒有時收起合計', () => {
    const committed = row(1, { original: { phase: 'committed', deduction: 20, reward: 0 } })
    expect(buildCheckinResult(round([committed, row(2, { original: { phase: 'rejected' } })])))
      .toMatchObject({ estimated: false, deduction: 20, reward: 0 })
    expect(buildCheckinResult(round([committed, row(2, { original: undefined })])))
      .toMatchObject({ deduction: null, buckets: { pending: 0, established: 1 } })
    expect(buildCheckinResult(round([committed, row(2, { original: { phase: 'committed' } })])))
      .toMatchObject({ deduction: null, reward: null })
  })

  it('172、173：新舊拒絕維持原列、一般提示且不能重送', () => {
    const rejected = { phase: 'rejected', proposalConflict: true, reason: '晚到提議' }
    const rows = [row(1, { automatic: true, original: rejected }), row(2, { original: { phase: 'rejected', code: 'STALE_STATE' } }),
      row(3, { automatic: true, original: { ...rejected, handled: true } })]
    const before = buildCheckinResult(round(rows))
    const after = buildCheckinResult(round(rows, true))
    expect(planResultConfirmation(before)).toEqual({
      restore: [], abandon: [], uncommitted: ['op-1', 'op-2', 'op-3'],
    })
    expect(after.buckets).toMatchObject({ attention: 0, failed: 3 })
    expect(after.rows.map(({ result }) => result.reason)).toEqual(Array(3).fill('資料已更新'))
    expect(after.rows.map(({ result }) => [result.label, result.path])).toEqual([
      ['沒送成', null], ['沒送成', null], ['沒送成', null],
    ])
  })

  it('174～176、178：同一輪換成四組，實際獎勵收回和預估分開', () => {
    const rows = [
      row(1, { undo: { phase: 'committed', warning: '提醒', deduction: 4, reward: -5 } }),
      row(2, { original: { phase: 'cancelled' } }),
      row(3, { undo: { phase: 'queued', estimatedDeduction: 20 } }),
      row(4, { original: { phase: 'rejected' } }),
      row(5, { undo: { phase: 'conflict', blocked: { now: '補交' } } }),
    ]
    expect(buildCheckinResult(round(rows, true))).toMatchObject({
      buckets: { established: 0, undone: 1, abandoned: 1, pending: 1, attention: 1, failed: 1 },
      estimated: true, deduction: 24, reward: -5, canOpenConfirm: false,
    })
  })

  it('沒有建成時僅待送筆可放棄，零待送時無可執行筆', () => {
    const model = buildCheckinResult(round([
      row(1), row(2, { original: { phase: 'queued' } }), row(3, { original: { phase: 'rejected' } }),
    ]), { notCreated: true })
    expect(model.canOpenConfirm).toBe(true)
    expect(planResultConfirmation(model)).toEqual({ restore: [], abandon: ['op-2'], uncommitted: ['op-3'] })
    expect(planResultConfirmation(buildCheckinResult(round([row(1)]), { notCreated: true }))).toEqual({
      restore: [], abandon: [], uncommitted: [],
    })
  })
})
