import { applyReadRowsInTransaction } from '../../data/confirmed-data.js'
import { PIN_SETTING, UNSET_PIN } from '../../pin/pin-data.js'
import { getAccountSettingInTransaction, runStorageTransaction, saveAccountSettingInTransaction, saveClassStateInTransaction, saveLocalLoginInTransaction } from '../../storage/queue-storage.js'

// 全站一致的一套假資料（只有測試建置才有）。之後各畫面包都往這一份加，不另開第二份。
// 列的形狀照 docs/revamp/frontend-queue/01-收據與讀取格式逐欄對照.md「版本列」與樣本 read-state.json，不自創欄位。
// 村民與小隊照線框圖 1-共用.js（WF.S、WF.GROUPS、WF.LEAD），餘額照設計稿 D-假資料.js，
// 頭像照頭像圖庫定案名單：座號 1 到 25 依序用名單編號 1 到 25。只用「測試01」這類假名。

const pad = n => String(n).padStart(2, '0')
const id = suffix => `00000000-0000-4000-8000-${suffix.padStart(12, '0')}`

export const DEMO_ACCOUNT_ID = id('a001')
export const DEMO_CLASS_ID = id('c001')
export const DEMO_SCOPE = Object.freeze({ accountId: DEMO_ACCOUNT_ID, classId: DEMO_CLASS_ID })
export const DEMO_REVIEW_SCOPE = Object.freeze({ accountId: id('a002'), classId: id('c002') })

const STUDENT_COUNT = 25
const GROUPS = ['A', 'B', 'C', 'D', 'E', 'F']
const LEADER_SEATS = { A: 1, B: 5, C: 9, D: 13, E: 17, F: 21 }
const BALANCES = [
  1280, 640, 455, 90, 1120, 730, 210, 0, 385, 560, 140, 905, 470,
  60, 820, 300, 0, 1050, 245, 35, 680, 510, 120, 760, 400,
]
const AVATAR_KEYS = [
  'cat', 'fox', 'lion', 'rabbit', 'dog', 'bear', 'owl', 'giraffe', 'elephant', 'panda', 'koala', 'tiger', 'hamster',
  'cow', 'frog', 'chicken', 'unicorn', 'wolf', 'horse', 'zebra', 'hedgehog', 'otter', 'duck', 'eagle', 'deer',
]

export const studentIdOf = seat => id(`1${pad(seat)}`)
const groupOf = seat => (seat <= 24 ? GROUPS[Math.floor((seat - 1) / 4)] : null)
const seats = Array.from({ length: STUDENT_COUNT }, (_, index) => index + 1)

const classRow = {
  entity: 'class',
  key: { class_id: DEMO_CLASS_ID },
  rev: 1,
  value: {
    name: '測試班', alias: null, teacher_name: '測試老師', school_year: '115', status: 'active', cutover_date: null,
  },
}

const groupRows = GROUPS.map(group => ({
  entity: 'group',
  key: { group_key: group },
  rev: 1,
  value: { name: `${group} 小隊`, leader_student_id: studentIdOf(LEADER_SEATS[group]) },
}))

const studentRows = seats.map(seat => ({
  entity: 'student',
  key: { student_id: studentIdOf(seat) },
  rev: 1,
  value: {
    name: `測試${pad(seat)}`,
    seat_number: seat,
    avatar: `v2:${AVATAR_KEYS[seat - 1]}`,
    group_key: groupOf(seat),
    enrollment_status: 'enrolled',
    exempt_rules: [],
  },
}))

// 累計賺得的點數沒有設計稿依據，先用和餘額相同的值。
const accountRows = seats.map(seat => ({
  entity: 'account',
  key: { student_id: studentIdOf(seat) },
  rev: 1,
  value: { balance: BALANCES[seat - 1], total_earned: BALANCES[seat - 1] },
}))

export const DEMO_ROWS = Object.freeze([classRow, ...groupRows, ...studentRows, ...accountRows])

const DAY_MS = 24 * 60 * 60 * 1000

// 本機登入紀錄照登入那一包寫進去的八個欄位；權杖用一看就是假的字串。
export function buildDemoLogin(now, { expiresAt = new Date(now + 30 * DAY_MS).toISOString() } = {}) {
  return {
    accountId: DEMO_ACCOUNT_ID,
    teacherName: '測試老師',
    token: 'fake-token-for-local-tests-only',
    expiresAt,
    loginVia: 'direct',
    firstRelayedAt: null,
    requiresLogin: false,
    loggedInAt: now,
  }
}

// 在同一個交易寫本機登入紀錄、班級狀態與列（列經 applyReadRowsInTransaction 寫入，和讀取同步走同一條路）。
export async function seedDemoPin(tx, accountId) {
  if (await getAccountSettingInTransaction(tx, accountId, PIN_SETTING) === undefined) {
    await saveAccountSettingInTransaction(tx, accountId, PIN_SETTING, UNSET_PIN)
  }
}

export function seedDemoClass(db, { now }) {
  return runStorageTransaction(db, ['localLogin', 'classState', 'confirmedRows', 'accountSettings'], 'readwrite', async tx => {
    await saveLocalLoginInTransaction(tx, buildDemoLogin(now))
    await seedDemoPin(tx, DEMO_ACCOUNT_ID)
    await saveClassStateInTransaction(tx, DEMO_SCOPE, { notCreated: false, seenSeq: 1, appliedSeq: 1 })
    await applyReadRowsInTransaction(tx, DEMO_SCOPE, DEMO_ROWS)
  })
}
