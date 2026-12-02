import { openCorrectionRoundForm, showCorrectionRound } from '../correction/correction-round-dialogs.js'
import { correctionRoster, trackedCorrections } from '../correction/correction-model.js'
import { projectRows } from '../data/predicted-data.js'
import { CANCEL_CORRECTION, isOpenCorrection, REDO_CORRECTION } from '../ops/correction.definitions.js'
import { projectors } from '../ops/index.js'
import { describeTransaction, pendingTransactionChanges } from '../ops/ledger-state.js'
import { openVillagerPassport } from '../passport/open-passport.js'
import { openUndoBlocked } from '../undo-blocked/open-undo-blocked.js'
import { UNDO_BLOCKED_CARDS } from '../undo-blocked/undo-blocked-cards.js'
import { activeConnection } from './connection-actions.js'
import { actorTime, lineOf, rowOf, statusText } from './connection-model.js'

const itemStates = { held: '道具在背包', used: '道具已使用', returned: '道具已退貨' }

function correctionRow(connection, id) {
  return rowOf(connection, 'correction', 'correction_id', id)
}

function statusEvidence(connection, original, current) {
  const { student_id: studentId, task_id: taskId } = original.payload
  const row = connection.entities.submission.find(entry => entry.key.student_id === studentId && entry.key.task_id === taskId)
  const confirmed = !row?.incomplete && row?.rev > current.rev
  const status = statusText((confirmed ? row.value : current.value)?.status)
  const assignment = row?.value?.assignment_active !== false && Boolean(statusText(row?.value?.status ?? current.value?.status))
  return { status, confirmed, assignment }
}

function refundableTransaction(connection, original) {
  const { student_id: studentId, task_id: taskId } = original.payload
  const rows = connection.transactions
  const receipt = connection.results.find(result => result.op_id === original.op_id)?.receipt
  const effect = receipt?.result?.effects_added?.find(row =>
    row.subject_key === taskId && ['submission.late', 'submission.missing'].includes(row.event))
  if (!effect) return undefined
  const root = rows.find(row => row.transaction_id === effect.root_transaction_id && row.op_id === original.op_id &&
    row.student_id === studentId && row.kind === 'rule_auto' && !row.voided && !row.chain_broken)
  if (!root) return undefined
  const transaction = describeTransaction(root, rows)
  return transaction.canReverse && transaction.effectiveAmount < 0 &&
    !pendingTransactionChanges(connection.operations).has(root.transaction_id) ? root.transaction_id : undefined
}

export function connectionUndoEvidence(connection, record) {
  const targetId = record.operation.payload.target_op_id
  const original = connection.originals.get(targetId) ??
    (record.correctionOriginal?.op_id === targetId && record.correctionOriginal.type === REDO_CORRECTION
      ? record.correctionOriginal : null)
  const current = record.receipt?.current ?? record.current
  if (!original || !current) return null
  const { student_id: studentId, task_id: taskId, correction_id: correctionId, item_id: itemId } = original.payload
  const openRound = correctionRow(connection, current.correction_id)
  const round = correctionRow(connection, correctionId)
  const resolvedStudent = studentId ?? openRound?.value.student_id ?? round?.value.student_id
  const resolvedTask = taskId ?? openRound?.value.task_id ?? round?.value.task_id
  const line = lineOf(connection, { ...original, payload: { ...original.payload, student_id: resolvedStudent, task_id: resolvedTask } }, record.code)
  const paths = {}
  const canNavigate = line.student && !connection.notCreated
  const activeTask = line.task && !line.task.value.voided && line.task.value.due_on
  if (original.type === REDO_CORRECTION && ['basis_changed', 'open_round_exists'].includes(current.reason)) {
    const rows = projectRows(Object.values(connection.entities).flat(), connection.operations, projectors).rows
    const group = trackedCorrections(rows, correctionRoster(rows), connection.operations, {
      operations: [...connection.originals.values(), original],
    }).find(item => item.taskId === resolvedTask)
    const entries = canNavigate && activeTask && group ? [...group.entries, ...group.ended]
      .filter(entry => entry.person.id === resolvedStudent) : []
    const blocking = current.reason === 'open_round_exists'
    const card = blocking ? 'open-round' : 'correction-changed'
    const targets = blocking ? {
      'view-rounds': entries.find(entry => entry.id === current.correction_id && isOpenCorrection(entry.status)),
    } : {
      'return-for-redo': entries.find(entry => entry.actions.includes(REDO_CORRECTION)),
      'cancel-and-record-again': entries.find(entry => entry.actions.includes(CANCEL_CORRECTION)),
    }
    const paths = UNDO_BLOCKED_CARDS.find(item => item.key === card).paths
      .filter(path => path.closesOnly || targets[path.pathKey])
    return {
      card, subject: line.subject + ' · ' + line.action, title: group?.title, who: actorTime(current), paths,
      now: blocking ? '另有一輪訂正還沒結束' : '後來被改過，原本的動作是訂正',
      note: Object.values(targets).some(Boolean) ? undefined : '目前不能回復', correctionTargets: targets,
    }
  }
  let card
  let now
  let who = actorTime(current)
  switch (current.reason) {
    case 'basis_changed':
    case 'effect_already_active': {
      if (original.type.startsWith('correction.') && current.reason === 'basis_changed') {
        card = 'correction-changed'
        now = '後來被改過，原本的動作是訂正'
        break
      }
      const changedBy = connection.originals.get(current.last_op_id)
      card = current.reason === 'effect_already_active' ? 'effect-active'
        : changedBy?.type === 'legacy_effect.resolve' ? 'legacy-resolved' : 'status-changed'
      const evidence = statusEvidence(connection, original, current)
      now = evidence.status
      if (evidence.confirmed) who = null
      if (canNavigate && activeTask && evidence.assignment) paths['change-status'] = { taskId }
      if (canNavigate && card !== 'legacy-resolved') {
        const transactionId = refundableTransaction(connection, original)
        if (transactionId) paths['refund-deduction'] = { transactionId }
      }
      break
    }
    case 'open_round_exists':
      card = 'open-round'
      now = '另有一輪訂正還沒結束'
      if (canNavigate && activeTask && openRound && openRound.value.student_id === resolvedStudent &&
        openRound.value.task_id === resolvedTask && isOpenCorrection(openRound.value.status)) {
        paths['view-rounds'] = { correctionId: current.correction_id }
      }
      break
    case 'tx_changed_later':
      card = current.reversed ? 'tx-reversed' : 'tx-corrected'
      now = current.reversed ? '已退回' : Number.isFinite(current.effective_amount)
        ? '目前金額 ' + (current.effective_amount > 0 ? '+' : '') + current.effective_amount : null
      break
    case 'item_state_changed': {
      card = 'item-changed'
      const row = rowOf(connection, 'inventory_item', 'item_id', itemId)
      const newer = row?.rev > current.rev
      now = itemStates[newer ? row.value?.status : current.value?.status ?? current.status]
      if (newer) who = null
      break
    }
    default:
      return null
  }
  const spec = UNDO_BLOCKED_CARDS.find(item => item.key === card)
  const hiddenPaths = spec.paths.filter(path => !path.closesOnly && !paths[path.pathKey]).map(path => path.pathKey)
  return { card, subject: line.subject + ' · ' + line.action, now: now ?? line.reason, who, hiddenPaths, paths,
    studentId: resolvedStudent, studentTitle: line.student?.value.name }
}

export function showConnectionUndo(db, scope, evidence, opener) {
  const { paths, studentId, studentTitle, correctionTargets, title, ...options } = evidence
  if (correctionTargets) return openUndoBlocked({
    ...options, paths, returnFocus: opener,
    onPath(path, { close }) {
      const entry = correctionTargets[path]
      if (!activeConnection(db, scope) || !entry) return
      close()
      if (path === 'view-rounds') showCorrectionRound({ entry, title, opener })
      else openCorrectionRoundForm({ entry, title, db, scope, opener,
        action: path === 'return-for-redo' ? REDO_CORRECTION : CANCEL_CORRECTION })
    },
  })
  return openUndoBlocked({
    ...options, returnFocus: opener,
    onPath(path, { close }) {
      if (!activeConnection(db, scope) || !paths[path]) return
      close()
      openVillagerPassport({ studentId, title: studentTitle }, opener, paths[path])
    },
  })
}
