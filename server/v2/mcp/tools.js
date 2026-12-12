import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { readClassSnapshot, readQuery, writeTransaction } from '../db.js'

const maxResponseBytes = 256 * 1024
const classForbidden = '班級不存在或未授權'
const invalidSemester = '學期格式不合法'
const text = { type: 'string', minLength: 1, pattern: '^[^\\u0000]+$' }
const cursorText = { type: 'string', minLength: 1, pattern: '^[A-Za-z0-9_-]+$' }
const pageLimit = { type: 'integer', minimum: 1, maximum: 100, default: 30 }

const pageProperties = { class_id: text, limit: pageLimit, cursor: cursorText }
const pageSchema = {
  type: 'object', additionalProperties: false, required: ['class_id'], properties: pageProperties,
}
const classSchema = { ...pageSchema, properties: { class_id: text } }
const studentMarker = row => [row.seat_number, row.student_id]
const studentPageSchema = { ...pageSchema, properties: { ...pageProperties, student_id: text } }
const studentFilter = ({ student_id = null }) => [student_id]

const pages = {
  get_comments: {
    sql: 'SELECT * FROM ppt_agent.mcp_read_comments_with_assessments($1, $2, $3, $4, $5, $6, $7)',
    resultKey: 'comments',
    marker: studentMarker,
    filters: ({ semester, student_id = null }) => [semester, student_id],
  },
  get_students: {
    sql: 'SELECT * FROM ppt_agent.mcp_get_roster_with_subjects($1, $2, $3, $4, $5)',
    resultKey: 'students',
    marker: studentMarker,
  },
  get_rules: {
    sql: 'SELECT * FROM ppt_agent.mcp_get_rule_catalog($1, $2, $3, $4)',
    resultKey: 'rules',
    marker: row => [row.rule_id],
  },
  get_tasks_and_submissions: {
    sql: 'SELECT * FROM ppt_agent.mcp_get_schoolwork_with_subject($1, $2, $3, $4, $5, $6)',
    resultKey: 'tasks_and_submissions',
    marker: row => [row.task_id, row.student_id, row.correction?.correction_id],
  },
  get_agent_batches: {
    sql: 'SELECT * FROM ppt_agent.mcp_get_agent_batches($1, $2, $3, $4, $5)',
    resultKey: 'batches',
    marker: row => [row.effective_at, row.batch_id],
  },
  get_transactions: {
    sql: 'SELECT * FROM ppt_agent.mcp_get_transactions($1, $2, $3, $4, $5, $6)',
    resultKey: 'transactions',
    marker: row => [row.occurred_at, row.transaction_id],
    filters: studentFilter,
  },
  get_products: {
    sql: 'SELECT * FROM ppt_agent.mcp_get_products($1, $2, $3, $4)',
    resultKey: 'products',
    marker: row => [row.product_id],
  },
  get_backpacks: {
    sql: 'SELECT * FROM ppt_agent.mcp_get_backpacks($1, $2, $3, $4, $5, $6)',
    resultKey: 'backpacks',
    marker: studentMarker,
    filters: studentFilter,
  },
  get_groups: {
    sql: 'SELECT * FROM ppt_agent.mcp_get_groups($1, $2, $3, $4)',
    resultKey: 'groups',
    marker: row => [row.group_key],
  },
  get_announcements: {
    sql: 'SELECT * FROM ppt_agent.mcp_get_announcements($1, $2, $3, $4)',
    resultKey: 'announcements',
    marker: row => [row.announcement_id],
  },
  get_jobs: {
    sql: 'SELECT * FROM ppt_agent.mcp_get_jobs($1, $2, $3, $4)',
    resultKey: 'jobs',
    marker: row => [row.job_id],
  },
  get_duties: {
    sql: 'SELECT * FROM ppt_agent.mcp_get_duties($1, $2, $3, $4, $5)',
    resultKey: 'duties',
    marker: row => [row.date],
    filters: ({ date = null }) => [date],
  },
}

const classReads = {
  get_class_info: { sql: 'SELECT * FROM ppt_agent.mcp_get_class_info($1, $2)', resultKey: 'class_info' },
  get_seating: { sql: 'SELECT * FROM ppt_agent.mcp_get_seating($1, $2)', resultKey: 'seating' },
  get_settings: { sql: 'SELECT * FROM ppt_agent.mcp_get_settings($1, $2)', resultKey: 'settings' },
}

const uuidV4 = {
  type: 'string', minLength: 36, maxLength: 36,
  pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',
}
const optionalText = maxLength => ({ type: 'string', pattern: '^[^\\u0000]*$', ...(maxLength !== undefined && { maxLength }) })
const calendarDay = { type: 'string', format: 'date', minLength: 10, maxLength: 10, pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' }
const nullable = schema => ({ oneOf: [schema, { type: 'null' }] })
const taskFields = {
  title: text, task_type: text, page_text: nullable(optionalText()), due_on: calendarDay,
}
const correctionTarget = { correction_id: text }
const productTarget = { product_id: text }
const productQuantity = { type: 'integer', minimum: 0, maximum: 100000 }
const reverseEffects = { type: 'boolean' }
const objectSchema = (properties, required) => ({ type: 'object', additionalProperties: false, required, properties })
const expectSchema = {
  oneOf: [
    objectSchema({ rev: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER } }, ['rev']),
    objectSchema({ after_op: text }, ['after_op']),
  ],
}
const boundedText = maxLength => ({ ...text, maxLength })
const seatNumber = { type: 'integer', minimum: 1, maximum: 999 }
const seatingDimension = { type: 'integer', minimum: 1, maximum: 50 }
const groupKey = boundedText(50)
const classInfoFields = {
  name: boundedText(100), alias: optionalText(100), teacher_name: optionalText(100), school_year: boundedText(20),
}
const seatingFields = {
  rows: seatingDimension, cols: seatingDimension, view: boundedText(20),
  seats: { type: 'object', additionalProperties: text },
  objects: { type: 'object', additionalProperties: true },
  custom_objects: { type: 'array', minItems: 0, items: true },
}
const studentIds = { type: 'array', minItems: 0, uniqueItems: true, items: text }
const includeLegacyPeriods = { type: 'boolean' }
const jobTarget = { job_id: text }
const ruleTarget = { rule_id: text }
const commentTarget = { student_id: text, semester: { ...text, pattern: '^[0-9]{2,3}-[12]$' } }
const assessmentScore = { enum: ['', '完全符合', '大部分符合', '部分符合', '待改進'] }
const assessmentScoreKeys = [
  'respect_1', 'respect_2', 'respect_3', 'respect_4', 'respect_5',
  'cleanliness_1', 'cleanliness_2', 'cleanliness_3', 'cleanliness_4', 'cleanliness_5',
  'order_1', 'order_2', 'order_3', 'order_4', 'order_5',
  'courtesy_1', 'courtesy_2', 'courtesy_3', 'courtesy_4', 'courtesy_5',
  'environment_1', 'environment_2', 'environment_3', 'environment_4', 'environment_5',
]
const assessmentTextKeys = [
  'respect_suggestion', 'cleanliness_suggestion', 'order_suggestion', 'courtesy_suggestion', 'environment_suggestion',
  'group_activity', 'school_service', 'community_service', 'school_performance', 'external_performance',
]
const businessSettingKeys = [
  'currency', 'correctionOverdueGraceDays', 'currentSemester', 'taskTypes', 'ruleCategories',
  'semesterPeriods', 'shopMeta', 'dutyJobId', 'schoolCommentClass', 'subjects',
]
function operationSchema(type, payload, expect) {
  const properties = { type: { const: type }, op_id: uuidV4, payload }
  if (expect) properties.expect = expect
  return objectSchema(properties, Object.keys(properties))
}
const submitTool = {
  name: 'submit_operations',
  description: '有序提交點收、加扣分、規則、作業、訂正、點數更正、購買商品、使用道具、商品設定、村莊資料與封存、村民名冊、不用交的科目、小隊、公告與座位表、規則與職務設定、值日生、發放薪資、村莊設定、評語與評量。改鎖定的欄位要先解鎖。座位表同一格不能同時放學生和物件。在家自學的學生不能記訂正。可撤銷本班的單筆操作或小野的整批，回傳逐筆收據。',
  inputSchema: objectSchema({
    class_id: text,
    call_id: uuidV4,
    note: optionalText(1000),
    ops: {
      type: 'array', minItems: 1, maxItems: 50,
      items: {
        oneOf: [
          operationSchema('submission.set_status', objectSchema({
            student_id: text, task_id: text, status: {
              enum: ['pending', 'on_time', 'late', 'missing', 'leave', 'exempt', 'makeup'],
            },
            only_if_no_proposal: { type: 'boolean' },
          }, ['student_id', 'task_id', 'status']), expectSchema),
          operationSchema('points.adjust', objectSchema({
            student_id: text, amount: { type: 'integer', minimum: -100000, maximum: 100000, not: { const: 0 } },
            reason: optionalText(100),
          }, ['student_id', 'amount'])),
          operationSchema('points.apply_rule', objectSchema({
            student_id: text, rule_id: text, rule_version: { type: 'integer', minimum: 1, maximum: 2147483647 },
          }, ['student_id', 'rule_id', 'rule_version'])),
          operationSchema('op.undo', objectSchema({ target_op_id: text }, ['target_op_id'])),
          operationSchema('batch.undo', objectSchema({
            batch_id: text, expect_op_count: { type: 'integer', minimum: 1, maximum: 50 },
          }, ['batch_id', 'expect_op_count'])),
          operationSchema('task.create', objectSchema({
            task_id: uuidV4, ...taskFields, published_on: calendarDay, subject: boundedText(50),
            assignee_ids: { type: 'array', minItems: 1, uniqueItems: true, items: text },
          }, ['task_id', 'title', 'task_type', 'published_on', 'due_on'])),
          operationSchema('task.update', {
            ...objectSchema({ task_id: text, ...taskFields }, ['task_id']), minProperties: 2,
          }, expectSchema),
          operationSchema('task.void', objectSchema({
            task_id: text, reverse_effects: reverseEffects,
          }, ['task_id', 'reverse_effects']), expectSchema),
          operationSchema('task.restore', objectSchema({ task_id: text }, ['task_id']), expectSchema),
          operationSchema('correction.require', objectSchema({
            correction_id: uuidV4, task_id: text, student_id: text,
            due_on: nullable(calendarDay), note: nullable(optionalText(100)),
          }, ['correction_id', 'task_id', 'student_id'])),
          operationSchema('correction.mark_returned', objectSchema(correctionTarget, ['correction_id']), expectSchema),
          operationSchema('correction.confirm', objectSchema(correctionTarget, ['correction_id']), expectSchema),
          operationSchema('correction.redo', objectSchema({
            ...correctionTarget, next_correction_id: uuidV4, next_due_on: nullable(calendarDay),
          }, ['correction_id', 'next_correction_id']), expectSchema),
          operationSchema('correction.cancel', objectSchema({
            ...correctionTarget, reverse_effects: reverseEffects,
          }, ['correction_id', 'reverse_effects']), expectSchema),
          operationSchema('correction.set_due', objectSchema({
            ...correctionTarget, due_on: nullable(calendarDay),
          }, ['correction_id', 'due_on']), expectSchema),
          operationSchema('tx.correct', objectSchema({
            transaction_id: text, expect_effective_amount: { type: 'number' },
            new_amount: { type: 'integer', minimum: -100000, maximum: 100000 }, reason: optionalText(100),
          }, ['transaction_id', 'expect_effective_amount', 'new_amount'])),
          operationSchema('shop.purchase', objectSchema({
            student_id: text, ...productTarget, item_id: uuidV4, expect_price_points: { type: 'number', minimum: 0 },
          }, ['student_id', 'product_id', 'item_id', 'expect_price_points'])),
          operationSchema('inventory.use', objectSchema({ item_id: text }, ['item_id'])),
          operationSchema('product.save', objectSchema({
            ...productTarget, name: { ...text, maxLength: 100 }, price: productQuantity,
            stock: productQuantity, initial_stock: productQuantity, price_unit: { enum: ['point', 'fish', 'cookie'] },
            icon: optionalText(), description: optionalText(),
          }, ['product_id', 'name', 'price', 'stock', 'initial_stock', 'price_unit']), expectSchema),
          operationSchema('product.retire', objectSchema(productTarget, ['product_id']), expectSchema),
          operationSchema('class.update_info', objectSchema(classInfoFields, Object.keys(classInfoFields)), expectSchema),
          operationSchema('class.set_status', objectSchema({
            status: { enum: ['active', 'archived'] },
          }, ['status']), expectSchema),
          operationSchema('student.add', objectSchema({
            student_id: uuidV4, seat_number: seatNumber, name: boundedText(100), group_key: nullable(groupKey),
          }, ['student_id', 'seat_number', 'name'])),
          operationSchema('student.update_profile', {
            ...objectSchema({
              student_id: text, name: boundedText(100), seat_number: seatNumber, avatar: nullable(optionalText(200)),
            }, ['student_id']),
            minProperties: 2,
          }, expectSchema),
          operationSchema('student.set_enrollment', objectSchema({
            student_id: text, enrollment_status: { enum: ['enrolled', 'home_study', 'transferred', 'archived'] },
          }, ['student_id', 'enrollment_status']), expectSchema),
          operationSchema('student.set_exempt_rules', objectSchema({
            student_id: text, rules: {
              type: 'array', minItems: 0, maxItems: 50,
              items: objectSchema({ keyword: boundedText(50), taskType: boundedText(50) }, ['keyword', 'taskType']),
            },
          }, ['student_id', 'rules']), expectSchema),
          operationSchema('student.set_exempt_subjects', objectSchema({
            student_id: text, subjects: { type: 'array', minItems: 0, maxItems: 50, uniqueItems: true, items: boundedText(50) },
          }, ['student_id', 'subjects']), expectSchema),
          operationSchema('group.assign_students', objectSchema({
            items: {
              type: 'array', minItems: 1, maxItems: 200,
              items: objectSchema({ student_id: text, group_key: groupKey, expect: expectSchema },
                ['student_id', 'group_key', 'expect']),
            },
          }, ['items'])),
          operationSchema('group.save', objectSchema({
            group_key: { ...groupKey, not: { const: 'unassigned' } },
            name: boundedText(100), leader_student_id: nullable(text),
          }, ['group_key', 'name']), expectSchema),
          operationSchema('announcement.save', objectSchema({
            announcement_id: text, text: boundedText(500), color: nullable(optionalText(30)),
            rotation: nullable({ type: 'number', minimum: -360, maximum: 360 }),
          }, ['announcement_id', 'text']), expectSchema),
          operationSchema('announcement.remove', objectSchema({
            announcement_id: text,
          }, ['announcement_id']), expectSchema),
          operationSchema('seating.save', objectSchema(seatingFields, Object.keys(seatingFields)), expectSchema),
          operationSchema('payroll.run', objectSchema({
            job_ids: { ...studentIds, minItems: 1 }, pay_date: calendarDay, include_legacy_periods: includeLegacyPeriods,
          }, ['job_ids'])),
          operationSchema('duty.set', objectSchema({
            date: calendarDay, student_ids: studentIds,
          }, ['date', 'student_ids']), expectSchema),
          operationSchema('duty.pay', objectSchema({
            date: calendarDay, include_legacy_periods: includeLegacyPeriods,
          }, ['date'])),
          operationSchema('job.save', objectSchema({
            ...jobTarget, title: boundedText(100), salary: productQuantity,
            cycle: { enum: ['daily', 'weekly', 'monthly', 'semester', 'once'] },
            icon: optionalText(), category: optionalText(),
          }, ['job_id', 'title', 'salary', 'cycle']), expectSchema),
          operationSchema('job.retire', objectSchema(jobTarget, ['job_id']), expectSchema),
          operationSchema('job.set_assignees', objectSchema({
            ...jobTarget, student_ids: studentIds,
          }, ['job_id', 'student_ids']), expectSchema),
          operationSchema('rule.save', objectSchema({
            ...ruleTarget, kind: { enum: ['manual', 'event'] },
            event: { enum: ['submission.late', 'submission.missing', 'daily_quest.complete',
              'correction.confirmed', 'correction.overdue'] },
            name: boundedText(100), amount: { type: 'integer', minimum: -100000, maximum: 100000 },
            icon: optionalText(), category: optionalText(),
          }, ['rule_id', 'kind', 'name', 'amount']), expectSchema),
          operationSchema('rule.retire', objectSchema(ruleTarget, ['rule_id']), expectSchema),
          operationSchema('setting.set', objectSchema({
            key: { enum: businessSettingKeys }, value: true,
          }, ['key', 'value']), expectSchema),
          operationSchema('comment.save', {
            ...objectSchema({
              ...commentTarget, observation: optionalText(5000), comment: optionalText(2000), motto: optionalText(200),
            }, Object.keys(commentTarget)),
            minProperties: 3,
          }, expectSchema),
          operationSchema('comment.set_lock', objectSchema({
            ...commentTarget, comment_locked: { type: 'boolean' }, motto_locked: { type: 'boolean' },
          }, [...Object.keys(commentTarget), 'comment_locked', 'motto_locked']), expectSchema),
          operationSchema('comment_assessment.save', {
            ...objectSchema({
              ...commentTarget,
              ...Object.fromEntries(assessmentScoreKeys.map(key => [key, assessmentScore])),
              ...Object.fromEntries(assessmentTextKeys.map(key => [key, optionalText()])),
            }, Object.keys(commentTarget)),
            minProperties: 3,
          }, expectSchema),
        ],
      },
    },
  }, ['class_id', 'call_id', 'ops']),
}

const tools = [
  {
    name: 'list_classes',
    description: '列出已授權班級、班級狀態及學期。',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  },
  {
    name: 'get_comments',
    description: '讀取已同步的單人評語或全班在籍名冊、評語、鎖定、評量與兩組版本。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['class_id', 'semester'],
      properties: { ...pageProperties, semester: text, student_id: text },
    },
  },
  { name: 'get_students', description: '按座號讀取班級名冊、分組、不用交的科目、舊免交規則與版本。', inputSchema: pageSchema },
  { name: 'get_rules', description: '讀取手動與事件規則、點數、圖示、類別、啟用狀態與版本；套規則加扣分只能用手動規則。', inputSchema: pageSchema },
  { name: 'get_tasks_and_submissions', description: '逐列讀取作業、科目、學生繳交與訂正狀態及版本。', inputSchema: pageSchema },
  { name: 'get_agent_batches', description: '讀取最近七天及待確認的小野批次、成立筆數與逐筆撤銷資格。', inputSchema: pageSchema },
  { name: 'get_transactions', description: '讀取原始交易、有效金額與更正資格。', inputSchema: studentPageSchema },
  { name: 'get_products', description: '讀取商品、換算後價格、庫存與版本。', inputSchema: pageSchema },
  { name: 'get_backpacks', description: '按座號讀取學生點數餘額及持有或已使用的道具。', inputSchema: studentPageSchema },
  { name: 'get_class_info', description: '讀取村莊基本資料、封存狀態與版本。', inputSchema: classSchema },
  { name: 'get_groups', description: '讀取小隊名稱、組長編號與版本。', inputSchema: pageSchema },
  { name: 'get_announcements', description: '讀取本班公告、移除狀態與版本。', inputSchema: pageSchema },
  { name: 'get_seating', description: '讀取本班座位表與版本。', inputSchema: classSchema },
  { name: 'get_jobs', description: '讀取本班職務、薪資、村民指派、值日職務與版本。', inputSchema: pageSchema },
  { name: 'get_duties', description: '由新到舊讀取本班值日名單及版本，可指定日期。',
    inputSchema: { ...pageSchema, properties: { ...pageProperties, date: calendarDay } } },
  { name: 'get_settings', description: '讀取本班村莊設定的原值及版本。', inputSchema: classSchema },
  submitTool,
]

export function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function matchesSchema(schema, value) {
  if (schema === true || schema === false) return schema
  if (schema.oneOf) return schema.oneOf.filter(option => matchesSchema(option, value)).length === 1
  if (Object.hasOwn(schema, 'const')) return schema.const === value
  if (schema.enum) return schema.enum.includes(value)
  if (schema.not && matchesSchema(schema.not, value)) return false

  switch (schema.type) {
    case 'object': {
      const { required = [], properties = {}, additionalProperties = false } = schema
      return isObject(value) && Object.keys(value).length >= (schema.minProperties ?? 0)
        && required.every(key => Object.hasOwn(value, key))
        && Object.entries(value).every(([key, entry]) =>
          matchesSchema(Object.hasOwn(properties, key) ? properties[key] : additionalProperties, entry))
    }
    case 'array':
      return Array.isArray(value) && value.length >= schema.minItems && value.length <= (schema.maxItems ?? Infinity)
        && (!schema.uniqueItems || new Set(value).size === value.length)
        && value.every(entry => matchesSchema(schema.items, entry))
    case 'null':
      return value === null
    case 'integer':
      return Number.isInteger(value) && value >= schema.minimum && value <= schema.maximum
    case 'number':
      return Number.isFinite(value) && value >= (schema.minimum ?? -Infinity) && value <= (schema.maximum ?? Infinity)
    case 'string': {
      if (typeof value !== 'string' || !value.isWellFormed() || !new RegExp(schema.pattern, 'u').test(value)) return false
      const length = [...value].length
      return length >= (schema.minLength ?? 0) && length <= (schema.maxLength ?? Infinity)
    }
    default:
      return schema.type === 'boolean' && typeof value === 'boolean'
  }
}

function toolError(text) {
  return { isError: true, content: [{ type: 'text', text }] }
}

function toolResult(data) {
  return { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data }
}

function withinResponseLimit(result, id) {
  return Buffer.byteLength(JSON.stringify({ jsonrpc: '2.0', id, result })) <= maxResponseBytes
}

function boundedResult(data, id, messages = []) {
  const result = toolResult(data)
  for (const text of messages) result.content.push({ type: 'text', text })
  return withinResponseLimit(result, id) ? result : toolError('資料超過回應大小上限')
}

function studentGroupState({ student_id, rev, last_op_id, value }) {
  return { student_id, rev, last_op_id, value: { group_key: value.group_key } }
}

function projectClassroomState(scope, payload, current) {
  const { rev, last_op_id, value } = current
  const version = { rev, last_op_id }
  switch (scope) {
    case 'class':
      return { class_id: payload.class_id, ...version, value: { status: value.status } }
    case 'student':
      return {
        student_id: payload.student_id, ...version,
        value: { seat_number: value.seat_number, enrollment_status: value.enrollment_status, group_key: value.group_key },
      }
    case 'group':
      return current.items ? { items: current.items.map(studentGroupState) } : {
        group_key: payload.group_key, ...version, value: value && { leader_student_id: value.leader_student_id },
      }
    case 'announcement':
      return { announcement_id: payload.announcement_id, ...version, value: value && { removed: value.removed } }
    case 'seating':
      return version
  }
}

const managementTargetKeys = { job: 'job_id', rule: 'rule_id', duty: 'date', setting: 'key' }
const paidKeys = ['job_id', 'period', 'date', 'student_id', 'transaction_id', 'amount']
const skippedKeys = ['job_id', 'period', 'date', 'student_id', 'reason']
const selectKeys = (row, keys) => Object.fromEntries(keys.filter(key => Object.hasOwn(row, key)).map(key => [key, row[key]]))

function projectManagementReceipt(projected, receipt, type, payload, scope) {
  const { code, current, status } = receipt
  if (status === 'committed') {
    if (type === 'payroll.run' || type === 'duty.pay') {
      projected.result = {
        paid: receipt.result.paid.map(row => selectKeys(row, paidKeys)),
        skipped: receipt.result.skipped.map(row => selectKeys(row, skippedKeys)),
      }
    } else if (type === 'job.retire') {
      projected.result = { duty_job_cleared: receipt.changes.some(({ entity, key }) =>
        entity === 'setting' && key.key === 'dutyJobId') }
    }
  } else if (code === 'STALE_STATE' && current) {
    const { rev, last_op_id, value } = current
    const key = managementTargetKeys[scope]
    projected.current = {
      [key]: payload[key], rev, last_op_id,
      ...((scope === 'job' || scope === 'rule') && value && { value: { disabled: value.disabled } }),
    }
  }
  return projected
}

function projectReceipt(receipt, { type, payload }, class_id) {
  const { op_id, status, code, class_seq, replayed, current } = receipt
  const projected = { op_id, status, code, class_seq, replayed }
  if (status === 'committed' && ['submission.set_status', 'op.undo', 'batch.undo'].includes(type)) {
    projected.result = { cancelled_proposal_count: receipt.result?.cancelled_proposal_count ?? 0 }
  }
  if (type === 'op.undo' || type === 'batch.undo') {
    if (code === 'STALE_STATE' && type === 'batch.undo' && current) {
      projected.current = { op_count: current.op_count }
    } else if (code === 'UNDO_CONFLICT' && current) {
      projected.current = { reason: current.reason }
    } else if (status === 'committed' && type === 'op.undo') {
      const { target_type, reversal_amounts } = receipt.result
      Object.assign(projected.result, { target_type, reversal_amounts })
    } else if (status === 'committed' && type === 'batch.undo') {
      projected.result.items = receipt.result.items.map(item => ({
        target_op_id: item.target_op_id,
        code: item.code ?? 'OK',
        ...(item.code === 'UNDO_CONFLICT' && { reason: item.current?.reason }),
      }))
      projected.warnings = receipt.warnings.map(({ code, target_op_id }) => ({ code, target_op_id }))
    }
    return projected
  }
  const isTask = type.startsWith('task.')
  const isCorrection = type.startsWith('correction.')
  if (isTask || isCorrection) {
    if (type === 'task.void' && status === 'committed') {
      const { reversal_amounts, cancelled_proposal_count } = receipt.result
      projected.result = { reversal_amounts, cancelled_proposal_count }
    } else if (type === 'correction.require' && code === 'INVALID_TRANSITION' && current?.reason === 'home_study') {
      projected.current = { reason: 'home_study' }
    } else if (code === 'STALE_STATE' && current) {
      const { rev, last_op_id, value } = current
      projected.current = isTask ? {
        task_id: payload.task_id, rev, last_op_id,
        value: { status: value.voided ? 'voided' : 'active', due_on: value.due_on },
      } : {
        correction_id: payload.correction_id, rev, last_op_id,
        value: { status: value.status, round: value.round, due_on: value.due_on },
      }
    }
    return projected
  }
  if (type === 'tx.correct') {
    if (code === 'STALE_STATE' && current) {
      const { transaction_id, effective_amount } = current
      projected.current = { transaction_id, effective_amount }
    }
    return projected
  }
  if (type === 'product.save' || type === 'product.retire') {
    if (code === 'STALE_STATE' && current) {
      const { rev, last_op_id, value } = current
      const { disabled, price, price_unit, stock } = value ?? {}
      projected.current = {
        product_id: payload.product_id, rev, last_op_id,
        value: value && { disabled, price, price_unit, stock },
      }
    }
    return projected
  }
  if (type === 'shop.purchase' || type === 'inventory.use') return projected
  if (['comment.save', 'comment.set_lock', 'comment_assessment.save'].includes(type)) {
    if (code === 'STALE_STATE' && current) {
      const { student_id, semester } = payload
      const { rev, last_op_id } = current
      projected.current = { student_id, semester, rev, last_op_id }
    }
    return projected
  }
  const scope = type.split('.')[0]
  if (Object.hasOwn(managementTargetKeys, scope) || type === 'payroll.run') {
    return projectManagementReceipt(projected, receipt, type, payload, scope)
  }
  if (['class', 'student', 'group', 'announcement', 'seating'].includes(scope)) {
    if (code === 'STALE_STATE' && current) {
      projected.current = projectClassroomState(scope, { ...payload, class_id }, current)
    }
    return projected
  }
  if (code === 'STALE_STATE' && current) {
    const { rev, last_op_id, value, proposal } = current
    projected.current = {
      rev, last_op_id,
      value: value && { status: value.status, assignment_active: value.assignment_active },
      ...(proposal && { has_pending_proposal: true }),
    }
  } else if (code === 'RULE_VERSION_STALE' && current) {
    projected.current = { rev: current.rev, value: { amount: current.value.amount } }
  }
  return projected
}

async function submitOperations(pool, hash, { class_id, call_id, note = null, ops }, id) {
  if (new Set(ops.map(op => op.op_id)).size !== ops.length) return toolError('工具參數不合法')
  const receipt = await writeTransaction(pool, {}, async client => {
    const { rows } = await client.query('SELECT ppt_agent.mcp_submit_operations($1, $2, $3, $4, $5::jsonb) AS receipt',
      [hash, class_id, call_id, note, JSON.stringify(ops)])
    return rows[0].receipt
  })
  if (!receipt.receipts) return boundedResult(receipt, id)
  const messages = []
  const receipts = receipt.receipts.map((item, index) => {
    const operation = ops[index]
    if (item.code === 'INVALID_PAYLOAD' && operation.type === 'seating.save') {
      const { seats, objects } = operation.payload
      if (Object.keys(seats).some(position => Object.hasOwn(objects, position))) {
        messages.push(`操作 ${operation.op_id}：同一格不能同時放學生和物件。`)
      }
    }
    const projected = projectReceipt(item, operation, class_id)
    if (operation.type === 'correction.require' && projected.current?.reason === 'home_study') {
      messages.push(`操作 ${operation.op_id}：學生 ${operation.payload.student_id} 在家自學，不能記訂正。`)
    }
    return projected
  })
  return boundedResult({ call_id: receipt.call_id, receipts }, id, messages)
}

function cursorCodec(key, scope, marker) {
  const context = Buffer.from(JSON.stringify(scope))

  function encode(row) {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    cipher.setAAD(context)
    const payload = cipher.update(JSON.stringify(marker(row)), 'utf8')
    return Buffer.concat([iv, cipher.final(), cipher.getAuthTag(), payload]).toString('base64url')
  }

  function decode(cursor) {
    const bytes = Buffer.from(cursor, 'base64url')
    if (bytes.length <= 28 || bytes.toString('base64url') !== cursor) throw new Error()
    const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
    decipher.setAAD(context)
    decipher.setAuthTag(bytes.subarray(12, 28))
    const payload = Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()])
    return JSON.parse(payload.toString('utf8'))
  }

  return { encode, decode }
}

async function queryPage(pool, page, params, after, limit) {
  return readClassSnapshot(pool, { statementTimeoutMs: 3000 }, async client => {
    function read(marker, count) {
      return client.query(page.sql, [...params, ...marker, count])
    }

    const { rows } = await read(after, Math.min(limit + 1, pageLimit.maximum))
    if (rows.length > limit) return { rows: rows.slice(0, limit), more: true }
    if (rows.length < pageLimit.maximum) return { rows, more: false }

    // SQL caps each call at 100. Check for the extra row within the same snapshot.
    const last = rows.at(-1)
    const next = await read(page.marker(last), 1)
    return { rows, more: next.rows.length === 1 }
  })
}

function boundedPage(resultKey, rows, more, cursor, id) {
  let page = toolResult({ [resultKey]: [], next_cursor: null })
  for (const [index, row] of rows.entries()) {
    const next = more || index < rows.length - 1 ? cursor.encode(row) : null
    const candidate = toolResult({ [resultKey]: rows.slice(0, index + 1), next_cursor: next })
    if (!withinResponseLimit(candidate, id)) {
      return index === 0 ? toolError(resultKey === 'comments' ? '單筆評語超過回應大小上限' : '單筆資料超過回應大小上限') : page
    }
    page = candidate
  }
  return page
}

export function createMcpTools(pool) {
  const cursorKey = randomBytes(32)

  async function getPage(toolName, page, { hash, class_ids: classIds }, args, id) {
    const { class_id: classId, semester, limit = pageLimit.default } = args
    if (!classIds.includes(classId)) return toolError(classForbidden)
    if (toolName === 'get_comments' && !/^[0-9]{2,3}-[12]$/.test(semester)) return toolError(invalidSemester)

    const filters = page.filters?.(args) ?? []
    const cursor = cursorCodec(cursorKey, [toolName, classId, ...filters], page.marker)
    let after = page.marker({}).map(() => null)
    if (args.cursor !== undefined) {
      try {
        after = cursor.decode(args.cursor)
      } catch {
        return toolError('續頁游標無效')
      }
    }

    try {
      const { rows, more } = await queryPage(pool, page, [hash, classId, ...filters], after, limit)
      return boundedPage(page.resultKey, rows, more, cursor, id)
    } catch (error) {
      if (error.sqlState === '42501') return toolError(classForbidden)
      if (error.sqlState === '22023' && toolName === 'get_comments') return toolError(invalidSemester)
      throw error
    }
  }

  function findTool(name) {
    return tools.find(tool => tool.name === name)
  }

  async function call(tool, token, args, id) {
    if (!matchesSchema(tool.inputSchema, args)) return toolError('工具參數不合法')
    if (tool.name === submitTool.name) return submitOperations(pool, token.hash, args, id)
    const page = pages[tool.name]
    if (page) return getPage(tool.name, page, token, args, id)
    const classRead = classReads[tool.name]
    try {
      if (classRead) {
        if (!token.class_ids.includes(args.class_id)) return toolError(classForbidden)
        const { rows } = await readQuery(pool, classRead.sql, [token.hash, args.class_id])
        return boundedResult({ [classRead.resultKey]: rows, next_cursor: null }, id)
      }
      const { rows } = await readQuery(pool, 'SELECT * FROM ppt_agent.mcp_list_classes($1)', [token.hash])
      return boundedResult({ classes: rows }, id)
    } catch (error) {
      if (error.sqlState === '42501') return toolError(classForbidden)
      throw error
    }
  }

  return { list: tools, findTool, call }
}
