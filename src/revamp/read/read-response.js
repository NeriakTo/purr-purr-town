import { serializeEntityKey } from '../storage/queue-storage.js'

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export const isSequence = value => Number.isSafeInteger(value) && value >= 0
const text = value => typeof value === 'string' && value.length > 0
const objects = items => Array.isArray(items) && items.every(object)
const timeText = value => text(value) && Number.isFinite(Date.parse(value))
const cursor = value => value === null || text(value)

function validRow(row) {
  if (!object(row) || !text(row.entity) || !isSequence(row.rev) || !object(row.value)) return false
  try {
    serializeEntityKey(row.key)
    return true
  } catch {
    return false
  }
}

const rows = items => Array.isArray(items) && items.every(validRow)

function streamItems(stream, items) {
  if (!objects(items)) return false
  if (stream === 'operations') return items.every(item => text(item.op_id) && isSequence(item.class_seq))
  return items.every(item => text(item.transaction_id) && text(item.student_id) &&
    timeText(item.occurred_at) && (item.class_seq === null || isSequence(item.class_seq)))
}

function streamPage(stream, page) {
  return object(page) && streamItems(stream, page.items) && cursor(page.next)
}

export const streams = ['transactions', 'operations']

export function validClassRead(body, hasPages) {
  return object(body) && isSequence(body.class_seq) && rows(body.rows) &&
    streams.every(stream => hasPages ? streamPage(stream, body[stream]) : streamItems(stream, body[stream])) &&
    objects(body.legacy_effects) && body.legacy_effects.every(effect => text(effect.effect_id)) &&
    objects(body.payroll) && objects(body.agent_batches)
}

export function validCursorRead(body, stream) {
  return streamPage(stream, body) && isSequence(body.class_seq) && body.stream === stream && !Object.hasOwn(body, 'rows')
}

export function validClasses(body) {
  return object(body) && objects(body.classes) && body.classes.every(item =>
    text(item.class_id) && isSequence(item.class_seq) && isSequence(item.rev) && object(item.value) &&
    (item.last_export_at === null || timeText(item.last_export_at))) &&
    new Set(body.classes.map(item => item.class_id)).size === body.classes.length
}

export function validExport(body, classId) {
  return object(body) && body.export_v === 1 && timeText(body.exported_at) && body.class_id === classId &&
    timeText(body.server_time) && isSequence(body.class_seq) && rows(body.rows) && streamItems('transactions', body.transactions) &&
    objects(body.effects) && objects(body.rule_versions)
}

export const invalidResponse = () => ({ kind: 'invalid_response' })

function decodeError(status, error) {
  switch (status) {
    case 401:
      if (error?.code === 'AUTH_REQUIRED' || error?.code === 'AUTH_EXPIRED') return { kind: 'login_required' }
      break
    case 403:
      if (error?.code === 'CLASS_FORBIDDEN') return { kind: 'class_forbidden' }
      if (error?.code === 'ORIGIN_FORBIDDEN') return { kind: 'server_error', code: 'ORIGIN_FORBIDDEN' }
      break
    case 429:
      if (error?.code === 'RATE_LIMITED' && isSequence(error.retry_after)) {
        return { kind: 'rate_limited', retryAfterSeconds: error.retry_after }
      }
      break
    case 503:
      if (error?.code === 'SERVER_BUSY') return { kind: 'server_error', code: 'SERVER_BUSY' }
      break
    case 500:
      if (error?.code === 'INTERNAL_ERROR') return { kind: 'server_error', code: 'INTERNAL_ERROR' }
      break
  }
  return invalidResponse()
}

export function decodeReadResponse(response) {
  if (response?.kind === 'lost') return { kind: 'unreachable' }
  if (response?.kind === 'gas_error') {
    switch (response.code) {
      case 'UPSTREAM_UNREACHABLE': return { kind: 'unreachable' }
      case 'AUTH_REQUIRED': return { kind: 'login_required' }
      case 'RELAY_FORBIDDEN': return { kind: 'relay_pass_required' }
      case 'ROUTE_NOT_ALLOWED': return { kind: 'server_error', code: 'ROUTE_NOT_ALLOWED' }
      default: return invalidResponse()
    }
  }
  if (response?.kind !== 'http' || typeof response.bodyText !== 'string') return invalidResponse()
  let body
  try {
    body = JSON.parse(response.bodyText)
  } catch {
    return invalidResponse()
  }
  if (response.status !== 200) return decodeError(response.status, body?.error)
  return { kind: 'body', body }
}
