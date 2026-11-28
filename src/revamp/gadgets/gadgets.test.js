import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { playChime } from './chime.js'
import { customSeconds, DEFAULT_DURATION, formatCountdown, PRESET_MINUTES, watchCountdown } from './clock.js'
import { drawCountWithin, drawStudents, eligibleDrawStudents } from './draw.js'

describe('專注時鐘', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-01T00:00:00Z'))
  })
  afterEach(() => vi.useRealTimers())

  function countdown(seconds) {
    const view = new EventTarget()
    const doc = new EventTarget()
    const onTick = vi.fn()
    const onExpire = vi.fn()
    const from = Date.now()
    const stop = watchCountdown(from + seconds * 1000, { view, doc, onTick, onExpire })
    return { view, doc, onTick, onExpire, from, stop }
  }

  it('預設與四個快選、舊站自訂解析與邊界', () => {
    expect(DEFAULT_DURATION).toBe(180)
    expect(PRESET_MINUTES.map(minute => formatCountdown(minute * 60))).toEqual(['01:00', '03:00', '05:00', '10:00'])
    expect(formatCountdown(0)).toBe('00:00')
    expect(customSeconds(0, 0)).toBe(0)
    expect(customSeconds('', '1.8')).toBe(1)
    expect(customSeconds(-1, 59)).toBe(-1)
    expect(customSeconds(99, 59)).toBe(5999)
    expect(customSeconds(100, 61)).toBe(6061)
  })

  it('牆鐘跳 45 秒只做一次更新，超過截止後恢復焦點只響一次', () => {
    const { view, doc, onTick, onExpire, from } = countdown(180)
    expect(onTick.mock.calls).toEqual([[180]])
    vi.setSystemTime(from + 44_000)
    vi.advanceTimersByTime(1000)
    expect(onTick.mock.calls).toEqual([[180], [135]])
    vi.setSystemTime(from + 183_000)
    view.dispatchEvent(new Event('focus'))
    doc.dispatchEvent(new Event('visibilitychange'))
    view.dispatchEvent(new Event('pageshow'))
    vi.advanceTimersByTime(60_000)
    expect(onTick.mock.calls).toEqual([[180], [135], [0]])
    expect(onExpire).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('暫停或卸載清除計時與恢復前景監聽，續跑從剩餘秒數開始', () => {
    const running = countdown(3)
    vi.advanceTimersByTime(1000)
    expect(running.onTick.mock.calls).toEqual([[3], [2]])
    running.stop()
    vi.advanceTimersByTime(45_000)
    running.doc.dispatchEvent(new Event('visibilitychange'))
    expect(running.onTick.mock.calls).toEqual([[3], [2]])
    expect(running.onExpire).not.toHaveBeenCalled()
    const resumed = countdown(2)
    vi.advanceTimersByTime(1999)
    expect(resumed.onExpire).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(resumed.onTick.mock.calls).toEqual([[2], [1], [0]])
    expect(resumed.onExpire).toHaveBeenCalledTimes(1)
  })
})

describe('到期鐘聲', () => {
  it('五音排在一條時間軸上，音訊被封鎖時不排程', () => {
    const notes = []
    const audio = {
      state: 'running', currentTime: 0, destination: {},
      createOscillator() {
        const oscillator = { frequency: {}, connect: vi.fn(), start: vi.fn(), stop: vi.fn(), addEventListener: vi.fn() }
        notes.push(oscillator)
        return oscillator
      },
      createGain() {
        return { gain: { setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() }, connect: vi.fn() }
      },
    }
    playChime({ ...audio, state: 'suspended' })
    expect(notes).toHaveLength(0)
    playChime(audio)
    expect(notes.map(note => note.frequency.value)).toEqual([523.25, 659.25, 783.99, 1046.5, 1318.5])
    expect(notes.map(note => note.start.mock.calls[0][0])).toEqual([0, 0.15, 0.3, 0.6, 0.72])
  })
})

describe('抽籤', () => {
  it('在校和在家自學可抽籤，轉出及封存排除', () => {
    const rows = [
      { key: { student_id: 'a' }, value: { name: '測試甲', avatar: 'cat', enrollment_status: 'enrolled' } },
      { key: { student_id: 'b' }, value: { name: '測試乙', enrollment_status: 'home_study' } },
      { key: { student_id: 'c' }, value: { name: '測試丙', enrollment_status: 'transferred' } },
      { key: { student_id: 'd' }, value: { name: '測試丁', enrollment_status: 'archived' } },
    ]
    expect(eligibleDrawStudents(rows)).toEqual([
      { id: 'a', name: '測試甲', avatar: 'cat' },
      { id: 'b', name: '測試乙', avatar: null },
    ])
    expect(eligibleDrawStudents(rows.slice(2))).toEqual([])
  })

  it('區分讀取中與已確認空班，並保留舊資料對缺值的處理', () => {
    expect(eligibleDrawStudents(undefined)).toBeUndefined()
    expect(eligibleDrawStudents([])).toEqual([])
    expect(eligibleDrawStudents([
      { key: { student_id: 'removed' }, value: null },
      { key: { student_id: 'old' }, value: {} },
    ])).toEqual([{ id: 'old', name: '', avatar: null }])
  })

  const students = [
    { id: 'a', name: '測試同名' },
    { id: 'b', name: '測試同名' },
    { id: 'c', name: '測試其他' },
  ]

  it('用固定亂數抽單人、多人、全班，同名以 ID 分開，每輪重抽', () => {
    expect(drawStudents(students, 1, () => 0.99)).toEqual([students[2]])
    expect(drawStudents(students, 2, () => 0)).toEqual(students.slice(0, 2))
    expect(drawStudents(students, 25, () => 0.99).map(item => item.id)).toEqual(['c', 'a', 'b'])
    expect(drawStudents(students, 1, () => 0.99)).toEqual([students[2]])
    expect(students.map(item => item.id)).toEqual(['a', 'b', 'c'])
  })

  it('空名單不取亂數，非空名單的人數限制在 1 到名單長度', () => {
    const random = vi.fn(() => 0)
    expect(drawStudents([], 1, random)).toEqual([])
    expect(random).not.toHaveBeenCalled()
    expect(drawStudents(students, 0, random)).toEqual([students[0]])
    expect(drawCountWithin(10, 3)).toBe(3)
    expect(drawCountWithin(10, 0)).toBe(1)
  })
})
