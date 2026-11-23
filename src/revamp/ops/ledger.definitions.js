import { listConfirmedRowsByEntityInTransaction } from '../data/confirmed-data.js'
import { listOperationsInTransaction, resolveExpectInTransaction } from '../storage/queue-storage.js'
import { pendingTransactionChanges } from './ledger-state.js'
import { noTargets } from './registry.js'
import { InvalidOperationInput, requireId, requireText } from './validation.js'

function prepareRuleApplication({ student_id, rule_id, rule_version }) {
  requireId(student_id, 'student_id')
  requireId(rule_id, 'rule_id')
  if (!Number.isInteger(rule_version) || rule_version < 1 || rule_version > 2147483647) {
    throw new InvalidOperationInput('rule_version', '規則版本須為 1 到 2147483647 的整數')
  }
  return { payload: { student_id, rule_id, rule_version } }
}

async function checkRuleApplication(tx, scope, { rule_id, rule_version }) {
  const rules = await listConfirmedRowsByEntityInTransaction(tx, scope, 'rule')
  const row = rules.find(rule => rule.key.rule_id === rule_id)
  if (row?.value == null) return { kind: 'rule_missing' }
  if (row.value.disabled === true) return { kind: 'rule_disabled' }
  if (row.value.kind !== 'manual') return { kind: 'rule_not_manual' }
  if (row.rev !== rule_version) {
    return { kind: 'rule_version_changed', rev: row.rev, amount: row.value.amount }
  }
  const version = await resolveExpectInTransaction(tx, scope, { entity: 'rule', key: row.key })
  if (version.after_op) return { kind: 'rule_pending', op_id: version.after_op }
}

function projectRuleApplication({ payload: { student_id, rule_id } }, readValue) {
  const amount = readValue('rule', { rule_id })?.amount
  const key = { student_id }
  const account = readValue('account', key)
  if (!Number.isFinite(amount) || !Number.isFinite(account?.balance) || !Number.isFinite(account?.total_earned)) {
    return null
  }
  return [{
    entity: 'account', key,
    value: { balance: account.balance + amount, total_earned: account.total_earned + amount },
  }]
}

function prepareReversal({ transaction_id, expect_effective_amount }) {
  requireId(transaction_id, 'transaction_id')
  if (!Number.isFinite(expect_effective_amount)) {
    throw new InvalidOperationInput('expect_effective_amount', '原有效金額須為有限數字')
  }
  return { payload: { transaction_id, expect_effective_amount } }
}

function prepareCorrection(input) {
  const { payload } = prepareReversal(input)
  const { new_amount, reason } = input
  if (!Number.isInteger(new_amount) || Math.abs(new_amount) > 100000) {
    throw new InvalidOperationInput('new_amount', '更正金額須為負 100000 到 100000 的整數')
  }
  payload.new_amount = new_amount
  if (reason !== undefined) {
    requireText(reason, 'reason', 0, 100)
    if (reason.trim()) payload.reason = reason
  }
  if (new_amount === payload.expect_effective_amount && payload.reason === undefined) {
    throw new InvalidOperationInput('new_amount', '金額相同時須填寫更正理由')
  }
  return { payload }
}

async function checkTransactionChange(tx, scope, { transaction_id }) {
  const pending = pendingTransactionChanges(await listOperationsInTransaction(tx, scope)).get(transaction_id)
  if (pending) return { kind: 'transaction_pending', op_id: pending.op_id }
}

const transactionChange = {
  project: () => null,
  describeTargets: noTargets,
  requiresConnection: false,
  checkInTransaction: checkTransactionChange,
}

export const definitions = [{
  type: 'points.apply_rule',
  prepare: prepareRuleApplication,
  project: projectRuleApplication,
  describeTargets: noTargets,
  requiresConnection: false,
  checkInTransaction: checkRuleApplication,
}, {
  ...transactionChange,
  type: 'tx.correct',
  prepare: prepareCorrection,
}, {
  ...transactionChange,
  type: 'tx.reverse',
  prepare: prepareReversal,
}]
