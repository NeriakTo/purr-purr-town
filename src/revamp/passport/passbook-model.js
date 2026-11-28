import { describeTransaction, pendingTransactionChanges, pendingUndos } from '../ops/ledger-state.js'
import { sameScope } from './passport-data.js'

const taipei = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Taipei', dateStyle: 'short' })
const number = new Intl.NumberFormat('zh-TW', { maximumFractionDigits: 20 })
export const digits = value => Number.isFinite(value) ? number.format(value) : '—'
export const signed = value => (value > 0 ? '+' : '') + digits(value)
const isChild = row => row.kind === 'correction' || row.kind === 'reversal'

export function taipeiDate(value) {
  if (!value) return ''
  const date = new Date(value)
  return Number.isNaN(+date) ? '' : taipei.format(date)
}

function validDay(value) {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value) && taipeiDate(value) === value
}

export function amountInput(value, allowZero = false) {
  const amount = Number(value)
  return /^[-+]?\d+$/.test(value.trim()) && Number.isInteger(amount) && Math.abs(amount) <= 100000 &&
    (allowZero || amount !== 0) ? amount : null
}

function compareEntries(a, b) {
  return (a.class_seq ?? 0) - (b.class_seq ?? 0) || Date.parse(a.occurred_at) - Date.parse(b.occurred_at) ||
    (a.transaction_id < b.transaction_id ? -1 : Number(a.transaction_id > b.transaction_id))
}

function decimalParts(amount) {
  const [mantissa, exponent = '0'] = String(amount).split('e')
  const [integer, fraction = ''] = mantissa.split('.')
  return { units: BigInt(integer + fraction), places: fraction.length - Number(exponent) }
}

function decimalScale(amounts) {
  const parts = amounts.map(decimalParts)
  const places = parts.reduce((max, value) => Math.max(max, value.places), 0)
  return {
    values: parts.map(value => value.units * 10n ** BigInt(places - value.places)),
    number: units => Number(units + 'e-' + places),
  }
}

function balancesFor(entries, balance, incomplete) {
  if (incomplete || !Number.isFinite(balance) || entries.some(row => !Number.isFinite(row.amount))) return null
  const amounts = decimalScale([...entries.map(row => row.amount), balance])
  let remaining = amounts.values.at(-1)
  const result = new Map()
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    result.set(entries[index].transaction_id, amounts.number(remaining))
    remaining -= amounts.values[index]
  }
  return remaining === 0n ? result : null
}

export function taskForDeduction(root, operations, confirmed, studentId, reachableTasks) {
  if (root.kind !== 'rule_auto' || !(root.amount < 0) || root.student_id !== studentId) return null
  const operation = operations.get(root.op_id)
  const payload = operation?.payload
  let target
  if (operation?.type === 'submission.set_status') target = payload
  if (operation?.type === 'confirmation.confirm') {
    target = confirmed.find(row => row.entity === 'confirmation' && !row.incomplete &&
      row.key.confirmation_id === payload.confirmation_id)?.value
  }
  return target?.student_id === studentId && reachableTasks.has(target.task_id) ? target.task_id : null
}

export function passbookRules(confirmed) {
  return confirmed.filter(row => row.entity === 'rule' && row.value?.kind === 'manual' && !row.value.disabled &&
    !row.incomplete && Number.isFinite(row.value.amount) && Number.isInteger(row.rev))
}

export function undoUseTarget(item, book) {
  if (item?.value.status !== 'used') return null
  const original = item.last_op_id ? book.byOp.get(item.last_op_id) : book.latestUse.get(item.key.item_id)
  return original?.type === 'inventory.use' && original.payload.item_id === item.key.item_id &&
    !book.reversedOperations.has(original.op_id) ? original : null
}

export function passbookModel(data, studentId, model) {
  const { confirmed, transactions, operations, queue, state } = data
  const entries = transactions.filter(row => row.student_id === studentId).sort(compareEntries)
  const byId = new Map(entries.map(row => [row.transaction_id, row]))
  const byOp = new Map(operations.map(op => [op.op_id, op]))
  const reachableTasks = new Set([...model.current, ...model.history].filter(task => !task.incomplete).map(task => task.id))
  const items = confirmed.filter(row => row.entity === 'inventory_item' && !row.incomplete && row.value?.student_id === studentId)
  const byItem = new Map(items.map(item => [item.key.item_id, item]))
  const byPurchase = new Map(items.filter(item => item.value.purchase_transaction_id)
    .map(item => [item.value.purchase_transaction_id, item]))
  const latestUse = new Map()
  for (const op of operations) {
    if (op.type !== 'inventory.use') continue
    const id = op.payload.item_id
    if ((latestUse.get(id)?.class_seq ?? -1) < op.class_seq) latestUse.set(id, op)
  }
  const account = confirmed.find(row => row.entity === 'account' && row.key.student_id === studentId)
  const balances = balancesFor(entries, model.balance, account?.incomplete ||
    (data.readSequence != null && data.readSequence > (state.readSyncedSeq ?? 0)))
  const setting = confirmed.find(row => row.entity === 'setting' && row.key.key === 'semesterPeriods' && !row.incomplete)?.value?.value
  const periods = ['midterm', 'final'].flatMap(key => {
    const { start, end } = setting?.[key] ?? {}
    return validDay(start) && validDay(end) && start <= end ? [{ key, start, end }] : []
  })
  const pendingChanges = pendingTransactionChanges(queue)
  const pendingUndo = pendingUndos(queue)
  const changesByRoot = new Map()
  const childSummaries = new Map()
  const reversedOperations = new Set()
  for (const row of entries) {
    const root = isChild(row) && byId.get(row.root_transaction_id)
    if (!root || isChild(root)) continue
    const group = changesByRoot.get(root.transaction_id) ?? [root]
    if (row.kind === 'correction') {
      const before = describeTransaction(root, group).effectiveAmount
      const after = describeTransaction(root, [...group, row]).effectiveAmount
      childSummaries.set(row.transaction_id, '更正：原本 ' + signed(before) + '，改成 ' + signed(after) +
        (row.reason ? '（' + row.reason + '）' : ''))
    } else {
      reversedOperations.add(root.op_id)
      const undo = byOp.get(row.op_id)
      const use = byOp.get(root.op_id)
      const item = undo?.type === 'op.undo' && undo.payload.target_op_id === root.op_id &&
        use?.type === 'inventory.use' && byItem.get(use.payload.item_id)
      childSummaries.set(row.transaction_id, root.kind === 'item_use' && item ?
        '復原使用：' + item.value.product_name + '回到背包' : '退回：' + (root.reason || root.transaction_id))
    }
    group.push(row)
    changesByRoot.set(root.transaction_id, group)
  }
  const groups = entries.filter(row => !childSummaries.has(row.transaction_id)).reverse().map(root => {
    const id = root.transaction_id
    const chain = changesByRoot.get(id) ?? [root]
    const description = describeTransaction(root, chain)
    const available = description.kind === 'found' && !isChild(root) && !root.voided && !root.chain_broken
    const purchase = root.kind === 'shop_purchase' && root.origin === 'op'
    const item = purchase ? byPurchase.get(id) : null
    const original = byOp.get(root.op_id)
    const target = item && original?.type === 'shop.purchase' && original.payload.student_id === studentId &&
      original.payload.item_id === item.key.item_id && original.payload.product_id === item.value.product_id ? original : null
    return {
      root, entries: chain, item,
      taskId: taskForDeduction(root, byOp, confirmed, studentId, reachableTasks),
      effectiveAmount: description.effectiveAmount, reversed: description.reversed,
      correct: available && description.canCorrect,
      reverse: available && description.canReverse,
      returnTarget: available && !description.reversed && item?.value.status === 'held' ? target : null,
      used: available && !description.reversed && item?.value.status === 'used',
      pending: pendingChanges.has(id) || Boolean(pendingUndo.get(root.op_id)),
    }
  })
  return { groups, periods, balances, childSummaries, byOp, latestUse, reversedOperations, pendingUndo, rules: passbookRules(confirmed) }
}

export function passbookPeriod(book, key) {
  const period = book.periods.find(item => item.key === key)
  const groups = book.groups.filter(({ root }) => {
    if (!period) return true
    if (isChild(root)) return false
    const date = taipeiDate(root.effective_at)
    return date >= period.start && date <= period.end
  })
  const entries = groups.flatMap(group => group.entries)
  const earned = decimalScale(entries.map(row => row.earned_delta).filter(Number.isFinite))
  return { groups, count: entries.length, net: earned.number(earned.values.reduce((sum, value) => sum + value, 0n)) }
}

export function passbookOutcome({ scope, id, event, synchronized, attention }) {
  const outcome = sameScope(scope, event) && event.op_id === id ? event.outcome : null
  if (outcome === 'committed' || synchronized) return '已存好'
  if (attention || ['rejected', 'programmer_error', 'cancelled'].includes(outcome)) return '沒存成'
  return '待送'
}

export function ruleRepeatNotice(scope, operation, event) {
  if (operation.type !== 'points.apply_rule' || !sameScope(scope, event) ||
      event.op_id !== operation.op_id || event.outcome !== 'committed' || !Array.isArray(event.warnings)) return null
  const { student_id, rule_id } = operation.payload
  for (const warning of event.warnings) {
    if (warning?.code !== 'POSSIBLE_DUPLICATE' || warning.student_id !== student_id || warning.rule_id !== rule_id) continue
    const actor = warning.prior_actor_kind === 'agent' ? '小野' :
      warning.prior_actor_kind === 'teacher' ? '另一位老師' : null
    const minutes = (event.receivedAt - Date.parse(warning.prior_at)) / 60_000
    if (actor && minutes >= 0 && minutes <= 10) {
      return `${actor} ${Math.max(1, Math.floor(minutes))} 分鐘前也記過這一條，可能重複`
    }
  }
  return null
}
