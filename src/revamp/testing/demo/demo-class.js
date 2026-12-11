import { applyReadRowsInTransaction } from '../../data/confirmed-data.js'
import { schoolCommentClassKey } from '../../ops/settings.definitions.js'
import { PIN_SETTING, UNSET_PIN } from '../../pin/pin-data.js'
import {
  getAccountSettingInTransaction, getClassStateInTransaction, getLocalLoginInTransaction, listOperationsInTransaction, requestResult,
  runStorageTransaction, saveAccountSettingInTransaction, saveClassStateInTransaction,
  saveLocalLoginInTransaction, serializeEntityKey,
} from '../../storage/queue-storage.js'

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
const DEMO_TOKEN = 'fake-token-for-local-tests-only'

export function demoClassId(login) {
  if (login?.token !== DEMO_TOKEN) return undefined
  return [DEMO_SCOPE, DEMO_REVIEW_SCOPE].find(scope => scope.accountId === login.accountId)?.classId
}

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
    exempt_subjects: [],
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

const demoSeating = {
  entity: 'seating', key: { class_id: DEMO_CLASS_ID }, rev: 1,
  value: {
    rows: 6, cols: 8, view: 'teacher',
    seats: Object.fromEntries(seats.slice(0, 18).map((seat, index) =>
      [Math.floor(index / 6) + '_' + (index % 6 + 1), studentIdOf(seat)])),
    objects: { '0_0': 'door', '0_7': 'bookshelf', '5_7': 'teacherdesk' }, custom_objects: [],
  },
}

const demoSetting = (key, value) => ({ entity: 'setting', key: { key }, rev: 1, value: { value } })
const demoRule = (key, name, amount, { category = null, event = null, disabled = false } = {}) => ({
  entity: 'rule', key: { rule_id: id(key) }, rev: 1,
  value: { name, amount, kind: event ? 'event' : 'manual', event, category, icon: null, disabled },
})
const demoProduct = (key, name, icon, stock, price, description = null, disabled = false) => ({
  entity: 'product', key: { product_id: id(key) }, rev: 1,
  value: { name, icon, stock, initial_stock: stock, price, price_unit: 'point', description, disabled },
})
const demoJob = (key, title, icon, salary, assignee_ids, category = '幹部') => ({
  entity: 'job', key: { job_id: id(key) }, rev: 1,
  value: { title, cycle: 'monthly', icon, salary, assignee_ids, category, disabled: false },
})
const demoJobs = [
  demoJob('e061', '班長', '👑', 100, [studentIdOf(1), studentIdOf(2)]),
  demoJob('e062', '整潔股長', '🧹', 50, [studentIdOf(5), studentIdOf(9)], '打掃'),
  demoJob('e063', '學藝股長', '📖', 80, [studentIdOf(13)]),
]
const demoSettingsRows = [
  demoSetting('ruleCategories', [{ id: id('ca01'), name: '上課', icon: '📖' }, { id: id('ca02'), name: '生活', icon: '🧹' }]),
  demoSetting('shopMeta', { name: '橘喵商店', icon: '🐱' }),
  demoSetting('currency', {
    base: { name: '積分', icon: '💎' }, tier1: { name: '小魚乾', rate: 100, icon: '🐟' },
    tier2: { name: '貓餅乾', rate: 1000, icon: '🍪' },
  }),
  demoRule('e021', '認真發言', 10, { category: '上課' }),
  demoRule('e022', '幫忙同學', 10, { category: '上課' }),
  demoRule('e023', '上課講話', -10, { category: '上課' }),
  demoRule('e024', '忘記帶課本', -10, { category: '上課' }),
  demoRule('e025', '吃零食', -5, { category: '上課', disabled: true }),
  demoRule('e026', '每日任務完成獎勵', 50, { event: 'daily_quest.complete' }),
  demoRule('e027', '遲交扣分', -10, { event: 'submission.late' }),
  demoRule('e028', '缺交扣分', -20, { event: 'submission.missing' }),
  demoRule('e029', '訂正確認', 10, { event: 'correction.confirmed' }),
  demoProduct('e041', '鉛筆', '✏️', 20, 50),
  demoProduct('e042', '換座位券', '🎫', 5, 300, '僅限午休時間使用'),
  demoProduct('e043', '貼紙', '🌟', 0, 30, null, true),
  ...demoJobs,
]

const payrollDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Taipei', dateStyle: 'short' })

async function seedDemoPayroll(tx, now, seq) {
  const store = tx.objectStore('derivedState')
  const previous = await requestResult(store.get([DEMO_SCOPE.accountId, DEMO_SCOPE.classId]))
  const today = payrollDate.format(now)
  if (previous?.payroll?.length && previous.payroll[0].pay_date === today) return
  const period = today.slice(0, 7)
  const payroll = demoJobs.map(({ key: { job_id }, value }, index) => ({
    job_id, pay_date: today, period, first_day: period + '-01', needs_legacy_confirmation: false,
    paid_students: index === 1 ? value.assignee_ids.map(student_id => ({ student_id, paid_on: today })) : [],
  }))
  await requestResult(store.put({
    ...DEMO_SCOPE, legacy_effects: [], agent_batches: [], ...previous, class_seq: Math.max(seq, previous?.class_seq ?? 0), payroll,
  }))
}

const DAY_MS = 24 * 60 * 60 * 1000

// 本機登入紀錄照登入那一包寫進去的八個欄位；權杖用一看就是假的字串。
export function buildDemoLogin(now, { expiresAt = new Date(now + 30 * DAY_MS).toISOString() } = {}) {
  return {
    accountId: DEMO_ACCOUNT_ID,
    teacherName: '測試老師',
    token: DEMO_TOKEN,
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

async function seedSchoolCommentClass(tx, scope) {
  const { accountId, classId } = scope
  const row = demoSetting(schoolCommentClassKey, { grade: 3, classNum: 12 })
  const address = [accountId, classId, row.entity, serializeEntityKey(row.key)]
  if (await requestResult(tx.objectStore('confirmedRows').get(address))) return
  const pending = await listOperationsInTransaction(tx, scope)
  if (pending.some(op => op.type === 'setting.set' && op.payload.key === schoolCommentClassKey)) return
  await applyReadRowsInTransaction(tx, scope, [row])
}

export function seedDemoClass(db, { now, withSettings = false, withSeating = false, withSchoolCommentClass = false }) {
  const stores = ['localLogin', 'classState', 'confirmedRows', 'accountSettings']
  if (withSettings) stores.push('derivedState')
  if (withSchoolCommentClass) stores.push('queuedOps')
  return runStorageTransaction(db, stores, 'readwrite', async tx => {
    const login = await getLocalLoginInTransaction(tx)
    if (demoClassId(login) !== DEMO_SCOPE.classId) await saveLocalLoginInTransaction(tx, buildDemoLogin(now))
    await seedDemoPin(tx, DEMO_ACCOUNT_ID)
    const state = await getClassStateInTransaction(tx, DEMO_SCOPE)
    const scope = { ...DEMO_SCOPE, ...(state.clearGeneration && { clearGeneration: state.clearGeneration }) }
    const seenSeq = Math.max(state?.seenSeq ?? 0, 1)
    const appliedSeq = Math.max(state?.appliedSeq ?? 0, 1)
    await saveClassStateInTransaction(tx, scope, { notCreated: false, seenSeq, appliedSeq,
      ...(withSettings && {
        listedOnServer: true,
        classesServerTime: new Date(Math.max(now, Date.parse(state.classesServerTime) || 0)).toISOString(),
        last_export_at: state.last_export_at ?? null,
      }),
      ...(state.clearGeneration && { clearedLocally: false }) })
    await applyReadRowsInTransaction(tx, scope, [
      ...DEMO_ROWS, ...(withSettings ? demoSettingsRows : []), ...(withSeating ? [demoSeating] : []),
    ])
    if (withSchoolCommentClass) await seedSchoolCommentClass(tx, scope)
    if (withSettings) await seedDemoPayroll(tx, now, Math.max(seenSeq, appliedSeq))
    return scope
  })
}
