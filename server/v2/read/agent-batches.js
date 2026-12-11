import { isDeepStrictEqual } from 'node:util'

const undoTypes = new Set(['op.undo', 'batch.undo'])
const classroomTypes = new Set([
  'class.update_info', 'class.set_status', 'student.add', 'student.update_profile', 'student.set_enrollment',
  'student.set_exempt_rules', 'student.set_exempt_subjects', 'group.assign_students', 'group.save', 'announcement.save',
  'announcement.remove', 'seating.save',
])
const managementFields = {
  'job.save': ['title', 'salary', 'icon', 'cycle', 'category', 'disabled'],
  'job.retire': ['disabled'],
  'job.set_assignees': ['assignee_ids'],
  'rule.save': ['name', 'amount', 'icon', 'category', 'disabled'],
  'rule.retire': ['disabled'],
  'duty.set': ['student_ids'],
  'setting.set': ['value'],
}
const managementTypes = Object.keys(managementFields)
const payrollTypes = new Set(['payroll.run', 'duty.pay'])
const commentTypes = new Set(['comment.save', 'comment.set_lock', 'comment_assessment.save'])

export const agentBatchSummaryTypes = new Set([
  'submission.set_status', 'points.adjust', 'points.apply_rule', ...undoTypes,
  'task.create', 'task.update', 'task.void', 'task.restore', 'correction.require',
  'correction.mark_returned', 'correction.confirm', 'correction.redo', 'correction.cancel', 'correction.set_due',
  'tx.correct', 'shop.purchase', 'inventory.use', 'product.save', 'product.retire',
  ...classroomTypes, ...managementTypes, ...payrollTypes, ...commentTypes,
])

const correctableSchoolworkTypes = new Set(['task.create', 'task.update', 'task.void', 'task.restore', 'correction.set_due'])
const productTypes = new Set(['product.save', 'product.retire'])
const correctableTypes = new Set([
  ...correctableSchoolworkTypes, ...productTypes, ...classroomTypes, ...managementTypes, ...commentTypes,
])

// 其他成員仍保留結果，供老師查閱批次撤銷。
export const agentBatchCorrectableTypes = new Set([
  'class.create', 'class.update_info', 'student.add', 'student.update_profile', 'student.set_enrollment',
  'student.set_exempt_rules', 'student.set_exempt_subjects', 'group.assign_students', 'group.save', 'task.create', 'task.update',
  'task.restore', 'submission.propose', 'correction.set_due', 'duty.set', 'product.save', 'product.retire',
  'job.save', 'job.retire', 'job.set_assignees', 'rule.save', 'rule.retire', 'announcement.save',
  'seating.save', 'setting.set', 'comment.save', 'comment.apply_generated', 'op.undo', 'batch.undo',
  'schedule.correction_overdue',
  'class.set_status', 'task.void', 'announcement.remove', 'comment.set_lock', 'comment_assessment.save',
])

function memberResult(member, supported, pointChanges) {
  const { is_new, status, item, undo_id, undo_batch, batch_undo_id, basis_changed, inactive } = member
  if (!is_new) return 'replayed'
  if (status !== 'committed' || item?.undo_op_id === null) return 'not_committed'
  if (pointChanges.length) return 'changed'
  if (item?.code === 'ALREADY_UNDONE') return 'previously_undone'
  if (undo_id) return batch_undo_id && undo_batch !== batch_undo_id ? 'previously_undone' : 'undone'
  if (correctableTypes.has(member.type) ||
    (item?.code === 'NOT_UNDOABLE' && agentBatchCorrectableTypes.has(member.type))) return 'correctable'
  if (item?.code === 'UNDO_CONFLICT' || basis_changed) return 'changed'
  if (inactive || item || !supported) return 'unavailable'
  return 'committed'
}

const taskChangeFields = ['title', 'task_type', 'subject', 'page_text', 'due_on', 'published_on', 'assignee_ids']

function projectSchoolworkChanges(type, changes) {
  const correction = type === 'correction.set_due'
  const change = changes?.find(({ entity }) => entity === (correction ? 'correction' : 'task'))
  const before = change?.prev_value
  const after = change?.value
  if (!after) return []
  const lifecycle = type === 'task.void' || type === 'task.restore'
  const fields = correction ? ['due_on'] : lifecycle ? ['voided'] : taskChangeFields
  if (type === 'task.create') {
    return fields.filter(field => Object.hasOwn(after, field)).map(field => ({ field, after: after[field] }))
  }
  if (!before) return []
  return fields.filter(field => Object.hasOwn(before, field) && Object.hasOwn(after, field) && before[field] !== after[field])
    .map(field => ({ field, before: before[field], after: after[field] }))
}

const productFields = ['name', 'icon', 'price', 'price_unit', 'stock', 'initial_stock', 'description', 'disabled']

function projectProductChanges(type, change) {
  const { prev_value: before, value: after } = change ?? {}
  if (!after) return []
  const fields = type === 'product.retire' ? ['disabled'] : productFields
  return fields.filter(field => Object.hasOwn(after, field) && (!before || change.rev === change.prev_rev || before[field] !== after[field]))
    .map(field => ({ field, ...(before && { before: before[field] }), after: after[field] }))
}

function projectCommentChanges(type, payload, changes) {
  const assessment = type === 'comment_assessment.save'
  const change = changes?.find(({ entity }) => entity === (assessment ? 'comment_assessment' : 'comment'))
  if (!change?.value) return []
  const { prev_value: before, value: after } = change
  if (assessment) {
    return Object.entries(after).map(([field, value]) => ({ field, before: before?.[field] ?? '', after: value }))
  }
  if (type === 'comment.set_lock') {
    return ['comment_locked', 'motto_locked']
      .filter(field => (before?.[field] ?? false) !== after[field])
      .map(field => ({ field, before: before?.[field] ?? false, after: after[field] }))
  }
  return ['observation', 'comment', 'motto'].filter(field => Object.hasOwn(payload, field))
    .map(field => ({ field, before: before?.[field] ?? '', after: after[field] }))
}

function projectChanges(member, productChange) {
  const { type, changes, payload, transaction_id } = member
  if (type === 'tx.correct') {
    return transaction_id ? [{ field: 'amount', before: payload.expect_effective_amount, after: payload.new_amount }] : []
  }
  if (productTypes.has(type)) return projectProductChanges(type, productChange)
  if (correctableSchoolworkTypes.has(type)) return projectSchoolworkChanges(type, changes)
  if (commentTypes.has(type)) return projectCommentChanges(type, payload, changes)
  return (changes ?? []).map(({ entity, key, prev_rev, rev }) => ({ entity, key, prev_rev, rev }))
}

const classroomFields = {
  'class.update_info': ['name', 'alias', 'teacher_name', 'school_year'],
  'class.set_status': ['status'],
  'student.add': ['name', 'seat_number', 'group_key'],
  'student.update_profile': ['name', 'seat_number', 'avatar'],
  'student.set_enrollment': ['enrollment_status'],
  'student.set_exempt_rules': ['exempt_rules'],
  'student.set_exempt_subjects': ['exempt_subjects'],
  'group.save': ['name'],
  'announcement.save': ['text', 'color', 'rotation', 'removed'],
  'announcement.remove': ['removed'],
}

function changedFields(before, after, fields) {
  return fields.filter(field => Object.hasOwn(after, field) && (!before || !isDeepStrictEqual(before[field], after[field])))
    .map(field => ({ field, ...(before && { before: before[field] }), after: after[field] }))
}

function seatingPositions(value) {
  return new Map(Object.entries(value?.seats ?? {}).map(([key, id]) => [id, key]))
}

function projectClassroomMember(member, references) {
  const { type, payload, changes } = member
  const { prev_value: before, value: after } = changes?.[0] ?? {}
  const { students, groups, announcements } = references
  const lookup = (values, key) => Object.hasOwn(values, key) ? values[key] : null
  const student = id => id == null ? null : lookup(students, id) ?? { id, seat: null, name: null }
  const group = key => key == null ? null : { key, name: lookup(groups, key) }
  const projected = { changes: [] }
  if (type === 'group.assign_students') {
    projected.changes = (changes ?? []).filter(change => change.prev_value?.group_key !== change.value?.group_key)
      .map(change => ({
        field: 'group', student: student(change.key.student_id),
        before: group(change.prev_value.group_key), after: group(change.value.group_key),
      }))
    projected.students = projected.changes.map(change => change.student).filter(Boolean)
    return projected
  }
  if (type === 'seating.save') {
    const previousSeats = seatingPositions(before)
    const nextSeats = seatingPositions(after)
    const moves = [...new Set([...previousSeats.keys(), ...nextSeats.keys()])]
      .filter(id => previousSeats.get(id) !== nextSeats.get(id))
      .map(id => ({
        field: 'seat', student: student(id),
        ...(before && { before: previousSeats.get(id) ?? null }), after: nextSeats.get(id) ?? null,
      }))
    projected.students = moves.map(move => move.student).filter(Boolean)
    if (after) projected.changes = [
      ...changedFields(before, after, ['rows', 'cols', 'view']), ...moves,
      ...changedFields(before, after, ['objects', 'custom_objects']),
    ]
    return projected
  }
  if (type === 'group.save') projected.group = group(payload.group_key)
  if (type.startsWith('announcement.')) {
    projected.announcement = { id: payload.announcement_id, text: lookup(announcements, payload.announcement_id) }
  }
  if (after) projected.changes = changedFields(before, after, classroomFields[type])
  if (type === 'group.save' && Object.hasOwn(payload, 'leader_student_id') && after) {
    for (const change of changedFields(before, after, ['leader_student_id'])) {
      projected.changes.push({
        field: 'leader', ...(before && { before: student(change.before) }), after: student(change.after),
      })
    }
  }
  return projected
}

const lookupReference = (records, id) => Object.hasOwn(records, id) ? records[id] : null
const managementStudent = (references, id) => lookupReference(references.students, id) ?? { id, seat: null, name: null }
const managementJob = (references, id) => typeof id === 'string' ?
  { id, title: lookupReference(references.jobs, id) } : null

function projectManagementMember({ type, payload, changes }, references) {
  const { prev_value: before, value: after } = changes?.[0] ?? {}
  const projected = { changes: [] }
  if (type.startsWith('job.')) projected.job = managementJob(references, payload.job_id)
  if (type.startsWith('rule.')) {
    projected.rule = { id: payload.rule_id, name: lookupReference(references.rules, payload.rule_id) }
  }
  if (type === 'duty.set') projected.date = payload.date
  if (type === 'setting.set') projected.setting = { key: payload.key }
  if (!after) return projected

  if (type === 'job.set_assignees' || type === 'duty.set') {
    const [key] = managementFields[type]
    const field = type === 'duty.set' ? 'roster' : 'assignees'
    const student = id => managementStudent(references, id)
    const previous = new Set(before?.[key])
    const next = new Set(after[key])
    projected.students = [
      ...[...previous].filter(id => !next.has(id)), ...[...next].filter(id => !previous.has(id)),
    ].map(student)
    projected.changes = changedFields(before, after, [key]).map(change => ({
      field, ...(Object.hasOwn(change, 'before') && { before: change.before.map(student) }), after: change.after.map(student),
    }))
    return projected
  }
  if (type === 'setting.set') {
    const job = value => payload.key === 'dutyJobId' ? managementJob(references, value) : value
    projected.changes = changedFields(before, after, ['value']).map(change => ({
      field: payload.key, ...(Object.hasOwn(change, 'before') && { before: job(change.before) }), after: job(change.after),
    }))
    return projected
  }
  const fields = managementFields[type]
  projected.changes = changedFields(before, after, type === 'rule.save' && !before ? [...fields, 'kind', 'event'] : fields)
  if (type === 'job.retire') {
    const clear = changes.find(({ entity, key }) => entity === 'setting' && key.key === 'dutyJobId')
    if (clear) projected.changes.push({
      field: 'duty_job', before: managementJob(references, clear.prev_value.value), after: null,
    })
  }
  return projected
}

function projectPayrollMember({ type, payload, payroll }, references) {
  const paid = (payroll?.paid ?? []).map(({ student_id, job_id, period, date, amount }) => ({
    student: managementStudent(references, student_id), job: managementJob(references, job_id),
    ...(period !== undefined ? { period } : { date }), amount,
  }))
  const skipped_counts = { already_paid: 0, legacy_period: 0, duty_job: 0 }
  for (const { reason } of payroll?.skipped ?? []) {
    if (Object.hasOwn(skipped_counts, reason)) skipped_counts[reason]++
  }
  return {
    ...(type === 'duty.pay' ? { date: payload.date } :
      { jobs: (Array.isArray(payload.job_ids) ? payload.job_ids : []).map(id => managementJob(references, id)).filter(Boolean) }),
    paid, skipped_counts, amount: null,
    students: [...new Map(paid.map(({ student }) => [student.id, student])).values()],
  }
}

async function queryReferences(client, classId, rows) {
  const studentIds = new Set()
  const groupKeys = new Set()
  const announcementIds = new Set()
  const jobIds = new Set()
  const ruleIds = new Set()
  for (const { members } of rows) {
    for (const { type, payload, changes, payroll } of members) {
      if (Object.hasOwn(managementFields, type)) {
        if (type.startsWith('job.')) jobIds.add(payload.job_id)
        if (type.startsWith('rule.')) ruleIds.add(payload.rule_id)
        for (const { key, prev_value: before, value: after } of changes ?? []) {
          if (key.key === 'dutyJobId') {
            jobIds.add(before?.value)
            jobIds.add(after?.value)
          }
          if (type === 'duty.set' || type === 'job.set_assignees') {
            const [field] = managementFields[type]
            for (const id of [...(before?.[field] ?? []), ...(after?.[field] ?? [])]) studentIds.add(id)
          }
        }
      }
      if (payrollTypes.has(type)) {
        for (const id of Array.isArray(payload.job_ids) ? payload.job_ids : []) jobIds.add(id)
        for (const { student_id, job_id } of payroll?.paid ?? []) {
          studentIds.add(student_id)
          jobIds.add(job_id)
        }
      }
      if (!classroomTypes.has(type)) continue
      if (type === 'group.save') groupKeys.add(payload.group_key)
      if (type === 'announcement.save' || type === 'announcement.remove') announcementIds.add(payload.announcement_id)
      for (const { key, prev_value: before, value: after } of changes ?? []) {
        if (type === 'group.assign_students') {
          studentIds.add(key.student_id)
          groupKeys.add(before?.group_key)
          groupKeys.add(after?.group_key)
        }
        if (type === 'group.save') {
          studentIds.add(before?.leader_student_id)
          studentIds.add(after?.leader_student_id)
        }
        if (type === 'seating.save') {
          for (const id of seatingPositions(before).keys()) studentIds.add(id)
          for (const id of seatingPositions(after).keys()) studentIds.add(id)
        }
      }
    }
  }
  const params = [studentIds, groupKeys, announcementIds, jobIds, ruleIds]
    .map(keys => [...keys].filter(key => typeof key === 'string'))
  if (params.every(keys => keys.length === 0)) return { students: {}, groups: {}, announcements: {}, jobs: {}, rules: {} }
  const { rows: [references] } = await client.query(`
    SELECT
      coalesce((SELECT jsonb_object_agg(student_id, jsonb_build_object('id', student_id, 'seat', seat_number, 'name', name))
        FROM ppt.students WHERE class_id = $1 AND student_id = ANY($2)), '{}'::jsonb) AS students,
      coalesce((SELECT jsonb_object_agg(group_key, name)
        FROM ppt.groups WHERE class_id = $1 AND group_key = ANY($3)), '{}'::jsonb) AS groups,
      coalesce((SELECT jsonb_object_agg(announcement_id, text)
        FROM ppt.announcements WHERE class_id = $1 AND announcement_id = ANY($4)), '{}'::jsonb) AS announcements,
      coalesce((SELECT jsonb_object_agg(job_id, title)
        FROM ppt.jobs WHERE class_id = $1 AND job_id = ANY($5)), '{}'::jsonb) AS jobs,
      coalesce((SELECT jsonb_object_agg(r.rule_id, v.name)
        FROM ppt.rules AS r JOIN ppt.rule_versions AS v USING (class_id, rule_id, rev)
        WHERE r.class_id = $1 AND r.rule_id = ANY($6)), '{}'::jsonb) AS rules
  `, [classId, ...params])
  return references
}

function projectMember(member, references) {
  const { op_id, type, is_new, status, payload, student, task_id, task_title, current_status, changes, amount } = member
  const isUndo = undoTypes.has(type)
  const supported = agentBatchSummaryTypes.has(type) && !isUndo
  const point_changes = member.point_changes.map(warning => ({
    original_amount: warning.original_amount, amount: warning.amount, current_amount: warning.current_amount,
  }))
  const result = memberResult(member, supported, point_changes)
  const can_undo = supported && !correctableTypes.has(type) && is_new && status === 'committed' && !member.undo_id && !member.inactive &&
    !member.basis_changed && member.item?.undo_op_id !== null && member.item?.code !== 'NOT_UNDOABLE' &&
    member.item?.code !== 'UNDO_CONFLICT'
  const base = { op_id, type, is_new, committed: is_new && status === 'committed', result, can_undo }
  if (base.committed && (type === 'submission.set_status' || isUndo)) {
    base.cancelled_proposal_count = member.cancelled_proposal_count ??
      (changes ?? []).filter(({ entity, value }) => entity === 'confirmation' && value?.status === 'superseded').length
  }
  if (isUndo) return { ...base, undo_targets: member.undo_targets }
  if (!supported) return base
  const productChange = productTypes.has(type) ? changes?.find(({ entity }) => entity === 'product') : null
  return {
    ...base, student, task_title, task_id, status: payload.status ?? null,
    current_status: member.item?.current?.value?.status ?? current_status,
    amount: amount ?? payload.amount ?? null, point_changes,
    transaction_id: member.transaction_id, basis_rev: member.basis_rev,
    ...(type.startsWith('correction.') && { correction_id: member.correction_id, round: member.round }),
    ...(type === 'task.void' && member.void_result),
    ...(type === 'tx.correct' && { root_transaction_id: member.root_transaction_id }),
    ...((type === 'shop.purchase' || type === 'inventory.use') && { item_id: payload.item_id, product: member.item_product }),
    ...(productTypes.has(type) && { product: { id: payload.product_id, name: productChange?.value?.name ?? member.product_name } }),
    ...(classroomTypes.has(type) ? projectClassroomMember(member, references) : { changes: projectChanges(member, productChange) }),
    ...(Object.hasOwn(managementFields, type) && projectManagementMember(member, references)),
    ...(payrollTypes.has(type) && projectPayrollMember(member, references)),
    ...(commentTypes.has(type) && { student_id: payload.student_id, semester: payload.semester }),
  }
}

function ledgerTargetJoins(op) {
  return `
    LEFT JOIN ppt.transactions AS requested_tx ON requested_tx.class_id = ${op}.class_id
      AND ${op}.type = 'tx.correct' AND requested_tx.transaction_id = ${op}.payload->>'transaction_id'
    LEFT JOIN ppt.transactions AS root_tx ON root_tx.class_id = requested_tx.class_id
      AND root_tx.transaction_id = CASE WHEN requested_tx.kind IN ('correction', 'reversal')
        THEN requested_tx.root_transaction_id ELSE requested_tx.transaction_id END
    LEFT JOIN ppt.inventory_items AS owned_item ON owned_item.class_id = ${op}.class_id
      AND ${op}.type IN ('inventory.use', 'shop.purchase') AND owned_item.item_id = ${op}.payload->>'item_id'
  `
}

const balanceDelta = `CASE WHEN change->>'entity' = 'account' THEN
  (change->'value'->>'balance')::numeric - (change->'prev_value'->>'balance')::numeric END`

export async function queryAgentBatches(client, classId, readTime) {
  const { rows } = await client.query(`
    WITH batches AS (
      SELECT call.*, EXISTS (
        SELECT 1 FROM ppt.confirmations AS held
        WHERE held.class_id = call.class_id AND held.batch_id = call.call_id
          AND held.kind = 'agent_held' AND held.status = 'pending'
      ) AS pending_held
      FROM ppt.agent_calls AS call
      WHERE call.class_id = $1
    ), members AS (
      SELECT call.call_id, call.class_id, op.op_id, op.committed_at,
        CASE WHEN original.type IN ('payroll.run', 'duty.pay') OR op.type IN ('payroll.run', 'duty.pay')
          THEN op.receipt->'changes' END AS salary_changes,
        CASE WHEN jsonb_typeof(op.payload->'student_id') = 'string' THEN op.type
             WHEN op.type = 'op.undo' THEN original.type ELSE op.type END AS type,
        CASE WHEN jsonb_typeof(op.payload->'student_id') = 'string' THEN op.payload
             WHEN op.type = 'op.undo' THEN original.payload ELSE op.payload END AS payload
      FROM batches AS call
      CROSS JOIN LATERAL jsonb_array_elements(call.entries) AS saved(entry)
      JOIN ppt.operations AS op ON op.class_id = call.class_id AND op.op_id = entry->>'op_id'
        AND op.status = 'committed'
      LEFT JOIN ppt.operations AS original ON original.class_id = op.class_id AND op.type = 'op.undo'
        AND original.op_id = op.payload->>'target_op_id' AND original.type <> 'op.undo'
      WHERE entry->'is_new' = 'true'::jsonb
    ), counts AS (
      SELECT member.call_id, count(DISTINCT member.op_id)::int AS op_count, max(member.committed_at) AS committed_at,
             array_agg(DISTINCT student.seat_number ORDER BY student.seat_number)
               FILTER (WHERE student.seat_number IS NOT NULL) AS seats
      FROM members AS member
      LEFT JOIN ppt.corrections AS correction
        ON correction.class_id = member.class_id AND member.type LIKE 'correction.%'
        AND correction.correction_id = member.payload->>'correction_id'
      LEFT JOIN ppt.confirmations AS confirmation ON confirmation.class_id = member.class_id
        AND member.type = 'confirmation.confirm' AND confirmation.confirmation_id = member.payload->>'confirmation_id'
      ${ledgerTargetJoins('member')}
      LEFT JOIN LATERAL (
        SELECT change->'key'->>'student_id' AS student_id
        FROM jsonb_array_elements(member.salary_changes) AS entries(change)
        WHERE (${balanceDelta}) <> 0
      ) AS salary ON true
      LEFT JOIN ppt.students AS student ON student.class_id = member.class_id AND student.student_id = CASE
        WHEN jsonb_typeof(member.payload->'student_id') = 'string' THEN member.payload->>'student_id'
        ELSE coalesce(correction.student_id, root_tx.student_id, owned_item.student_id, confirmation.student_id, salary.student_id) END
      GROUP BY member.call_id
    ), visible_batches AS (
      SELECT call.*, coalesce(counts.committed_at, call.created_at) AS effective_at,
             coalesce(counts.op_count, 0) AS op_count, coalesce(counts.seats, '{}') AS seats
      FROM batches AS call
      LEFT JOIN counts USING (call_id)
      WHERE call.pending_held OR coalesce(counts.committed_at, call.created_at)
        BETWEEN $2::timestamptz - interval '7 days' AND $2::timestamptz
    )
    SELECT call.call_id AS batch_id, to_jsonb(call.created_at) AS created_at, call.note,
           call.op_count, call.seats,
           call.pending_held, CASE WHEN call.pending_held THEN call.held_inputs END AS held_ops,
           to_jsonb(call.effective_at) AS effective_at,
           batch_undo.op_id IS NOT NULL AS undone,
           detail.members
    FROM visible_batches AS call
    LEFT JOIN ppt.operations AS batch_undo ON batch_undo.class_id = call.class_id
      AND batch_undo.type = 'batch.undo' AND batch_undo.status = 'committed'
      AND batch_undo.payload->>'batch_id' = call.call_id
    CROSS JOIN LATERAL (
      SELECT coalesce(jsonb_agg(jsonb_build_object(
        'op_id', entry->>'op_id', 'is_new', coalesce(entry->'is_new' = 'true'::jsonb, false),
        'type', op.type, 'status', op.status, 'payload', op.payload,
        'student', CASE WHEN student.student_id IS NOT NULL THEN jsonb_build_object(
          'id', student.student_id, 'seat', student.seat_number, 'name', student.name
        ) END,
        'task_id', coalesce(op.payload->>'task_id', round.task_id),
        'task_title', task.title, 'current_status', coalesce(round.status, submission.status::text),
        'correction_id', round.correction_id, 'round', round.round,
        'void_result', void_result.value,
        'basis_rev', coalesce(round.basis_rev, submission.basis_rev),
        'transaction_id', transaction.transaction_id,
        'root_transaction_id', root_tx.transaction_id,
        'product_name', product.name,
        'item_product', CASE
          WHEN op.type = 'shop.purchase' THEN jsonb_build_object(
            'id', op.payload->>'product_id', 'name', CASE WHEN op.status = 'committed' THEN owned_item.product_name ELSE product.name END
          )
          WHEN op.type = 'inventory.use' THEN jsonb_build_object('id', owned_item.product_id, 'name', owned_item.product_name)
        END,
        'changes', op.receipt->'changes', 'amount', transaction.amount, 'item', undo_item.item,
        'payroll', CASE WHEN op.type IN ('payroll.run', 'duty.pay') THEN op.receipt->'result' END,
        'cancelled_proposal_count', op.receipt->'result'->'cancelled_proposal_count',
        'undo_targets', coalesce(undo_targets.items, '[]'::jsonb),
        'undo_id', undo.op_id, 'undo_batch', undo.batch_id, 'batch_undo_id', batch_undo.op_id,
        'inactive', (op.type = 'submission.set_status' OR round.correction_id IS NOT NULL)
          AND op.receipt->'result'->'noop' <> 'true'::jsonb
          AND (task.voided OR student.enrollment_status IN ('transferred', 'archived')),
        'basis_changed', CASE
          WHEN op.type = 'submission.set_status' AND op.receipt->'result'->'noop' <> 'true'::jsonb
            THEN submission.basis_rev IS DISTINCT FROM (submission_change.change->>'rev')::integer
          WHEN round.correction_id IS NOT NULL THEN EXISTS (
            SELECT 1 FROM jsonb_array_elements(op.receipt->'changes') AS entries(change)
            LEFT JOIN ppt.corrections AS changed ON changed.class_id = call.class_id
              AND changed.correction_id = change->'key'->>'correction_id'
            WHERE change->>'entity' = 'correction' AND changed.basis_rev IS DISTINCT FROM (change->>'rev')::integer
          )
          WHEN op.type = 'tx.correct' AND transaction.transaction_id IS NOT NULL THEN EXISTS (
            SELECT 1 FROM ppt.transactions AS child JOIN ppt.operations AS later USING (class_id, op_id)
            WHERE child.class_id = transaction.class_id AND child.root_transaction_id = transaction.root_transaction_id
              AND child.kind IN ('correction', 'reversal') AND later.class_seq > op.class_seq
          )
          WHEN op.type = 'shop.purchase' THEN undo_inventory.status IS DISTINCT FROM 'held'
          WHEN op.type = 'inventory.use' THEN undo_inventory.status IS DISTINCT FROM 'used'
          ELSE false END,
        'point_changes', coalesce(warnings.items, '[]'::jsonb)
      ) ORDER BY position), '[]'::jsonb) AS members
      FROM jsonb_array_elements(call.entries) WITH ORDINALITY AS saved(entry, position)
      LEFT JOIN ppt.operations AS op ON op.class_id = call.class_id AND op.op_id = entry->>'op_id'
      LEFT JOIN ppt.corrections AS round ON round.class_id = call.class_id AND op.type LIKE 'correction.%'
        AND round.correction_id = op.payload->>'correction_id'
      ${ledgerTargetJoins('op')}
      LEFT JOIN ppt.products AS product ON product.class_id = call.class_id
        AND op.type IN ('shop.purchase', 'product.save', 'product.retire') AND product.product_id = op.payload->>'product_id'
      LEFT JOIN ppt.students AS student ON student.class_id = call.class_id
        AND student.student_id = coalesce(op.payload->>'student_id', round.student_id, root_tx.student_id, owned_item.student_id)
      LEFT JOIN ppt.tasks AS task ON task.class_id = call.class_id
        AND task.task_id = coalesce(op.payload->>'task_id', round.task_id)
      LEFT JOIN ppt.submissions AS submission ON submission.class_id = call.class_id
        AND submission.task_id = task.task_id AND submission.student_id = student.student_id
      LEFT JOIN ppt.transactions AS transaction ON transaction.class_id = call.class_id
        AND transaction.transaction_id = op.receipt->'result'->'transactions'->>0
      LEFT JOIN ppt.inventory_items AS undo_inventory ON undo_inventory.class_id = call.class_id
        AND op.type IN ('shop.purchase', 'inventory.use') AND undo_inventory.item_id = (
          SELECT change->'key'->>'item_id' FROM jsonb_array_elements(op.receipt->'changes') AS entries(change)
          WHERE change->>'entity' = 'inventory_item' LIMIT 1
        )
      LEFT JOIN ppt.operations AS undo ON undo.class_id = call.class_id AND undo.type = 'op.undo'
        AND undo.status = 'committed' AND undo.payload->>'target_op_id' = op.op_id
      LEFT JOIN LATERAL (
        SELECT jsonb_build_object(
          'reversal_amounts', coalesce(jsonb_agg(jsonb_build_object(
            'student', jsonb_build_object('id', fields.student_id, 'seat', affected.seat_number, 'name', affected.name),
            'amount', fields.amount
          ) ORDER BY position) FILTER (WHERE fields.amount <> 0), '[]'::jsonb),
          'cancelled_proposal_count', count(*) FILTER (WHERE change->>'entity' = 'confirmation'),
          'unresolved_legacy_effect_count', coalesce(jsonb_array_length(op.receipt->'result'->'unresolved_legacy_effects'), 0)
        ) AS value
        FROM jsonb_array_elements(op.receipt->'changes') WITH ORDINALITY AS entries(change, position)
        CROSS JOIN LATERAL (
          SELECT change->'key'->>'student_id' AS student_id, ${balanceDelta} AS amount
        ) AS fields
        LEFT JOIN ppt.students AS affected ON affected.class_id = call.class_id AND affected.student_id = fields.student_id
        WHERE op.type IN ('task.void', 'op.undo')
      ) AS void_result ON op.type IN ('task.void', 'op.undo')
      LEFT JOIN LATERAL (
        SELECT jsonb_agg(jsonb_build_object(
          'op_id', original.op_id, 'type', original.type, 'by', original.actor_kind,
          'student', CASE WHEN owner.student_id IS NOT NULL THEN jsonb_build_object(
            'id', owner.student_id, 'seat', owner.seat_number, 'name', owner.name
          ) END,
          'status', original.payload->'status',
          'amount', coalesce(to_jsonb(original_tx.amount), original.payload->'amount')
        ) || CASE WHEN original.type IN ('payroll.run', 'duty.pay') THEN
          jsonb_build_object('reversal_amounts', void_result.value->'reversal_amounts')
        ELSE '{}'::jsonb END ORDER BY reversed.position) AS items
        FROM (
          SELECT op.payload->>'target_op_id' AS target_id, 1::bigint AS position
          WHERE op.type = 'op.undo'
          UNION ALL
          SELECT item->>'target_op_id', position
          FROM jsonb_array_elements(op.receipt->'result'->'items') WITH ORDINALITY AS results(item, position)
          WHERE op.type = 'batch.undo' AND item->>'outcome' = 'undone'
        ) AS reversed
        JOIN ppt.operations AS original ON original.class_id = call.class_id AND original.op_id = reversed.target_id
          AND original.type <> 'op.undo'
        LEFT JOIN ppt.corrections AS correction ON correction.class_id = original.class_id
          AND correction.correction_id = original.payload->>'correction_id'
        LEFT JOIN ppt.confirmations AS confirmation ON confirmation.class_id = original.class_id
          AND original.type = 'confirmation.confirm' AND confirmation.confirmation_id = original.payload->>'confirmation_id'
        ${ledgerTargetJoins('original')}
        LEFT JOIN ppt.students AS owner ON owner.class_id = original.class_id
          AND owner.student_id = coalesce(original.payload->>'student_id', correction.student_id,
            root_tx.student_id, owned_item.student_id, confirmation.student_id)
        LEFT JOIN ppt.transactions AS original_tx ON original_tx.class_id = original.class_id
          AND original_tx.transaction_id = original.receipt->'result'->'transactions'->>0
        WHERE op.status = 'committed' AND op.type IN ('op.undo', 'batch.undo') AND entry->'is_new' = 'true'::jsonb
      ) AS undo_targets ON true
      LEFT JOIN LATERAL (
        SELECT change FROM jsonb_array_elements(op.receipt->'changes') AS changes(change)
        WHERE change->>'entity' = 'submission'
      ) AS submission_change ON op.type = 'submission.set_status'
      LEFT JOIN LATERAL (
        SELECT item FROM jsonb_array_elements(batch_undo.receipt->'result'->'items') AS items(item)
        WHERE item->>'target_op_id' = op.op_id
      ) AS undo_item ON entry->'is_new' = 'true'::jsonb
      LEFT JOIN LATERAL (
        SELECT jsonb_agg(warning || jsonb_build_object('current_amount',
          root.amount + coalesce((
            SELECT sum(child.amount) FROM ppt.transactions AS child
            WHERE child.class_id = root.class_id AND child.root_transaction_id = root.transaction_id
              AND child.kind IN ('correction', 'reversal')
          ), 0)) ORDER BY position) AS items
        FROM jsonb_array_elements(CASE WHEN undo.batch_id = batch_undo.op_id
          THEN batch_undo.receipt->'warnings' ELSE undo.receipt->'warnings' END)
          WITH ORDINALITY AS entries(warning, position)
        LEFT JOIN ppt.transactions AS root ON root.class_id = call.class_id
          AND root.transaction_id = warning->>'transaction_id'
        WHERE warning->>'code' = 'UNDO_EFFECT_MANUALLY_CHANGED'
          AND (warning->>'target_op_id' = op.op_id OR undo.batch_id IS DISTINCT FROM batch_undo.op_id
            OR batch_undo.op_id IS NULL)
      ) AS warnings ON true
    ) AS detail
    ORDER BY call.effective_at DESC, call.call_id COLLATE "C"
  `, [classId, readTime])
  const references = await queryReferences(client, classId, rows)
  return rows.map(row => {
    const members = row.members.map(member => projectMember(member, references))
    const additionalSeats = members.filter(member => member.committed)
      .flatMap(member => (member.students ?? []).map(student => student.seat)).filter(seat => seat !== null)
    const seats = additionalSeats.length ? [...new Set([...row.seats, ...additionalSeats])].sort((a, b) => a - b) : row.seats
    return { ...row, members, seats }
  })
}
