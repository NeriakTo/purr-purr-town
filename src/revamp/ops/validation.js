const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
// 資料庫的 JSONB 文字須能轉成 UTF-8。
const hasInvalidText = value => value.includes('\0') || /[\uD800-\uDFFF]/u.test(value)

export class InvalidOperationInput extends Error {
  constructor(field, message) {
    super(message)
    this.field = field
  }
}

export function requireId(value, field) {
  if (typeof value !== 'string' || !value.length || hasInvalidText(value)) {
    throw new InvalidOperationInput(field, '編號須為有效的非空字串')
  }
}

export function requireText(value, field, min, max) {
  if (typeof value === 'string' && !hasInvalidText(value)) {
    const length = [...value].length
    if (length >= min && length <= max) return
  }
  throw new InvalidOperationInput(field, '字數須在 ' + min + ' 到 ' + max + ' 字之間，且文字須有效')
}

export function newEntityId(randomUUID, field) {
  const id = randomUUID()
  if (typeof id !== 'string' || !UUID_V4.test(id)) {
    throw new InvalidOperationInput(field, '產生的編號須為第 4 版小寫 UUID')
  }
  return id
}

export function requireCalendarDay(value, field) {
  if (typeof value === 'string' && value.length === 10 && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value)
      && !value.startsWith('0000-')) {
    const day = new Date(value)
    if (Number.isFinite(day.getTime()) && day.toISOString().startsWith(value)) return
  }
  throw new InvalidOperationInput(field, '須填寫有效的西元日期，格式為 YYYY-MM-DD')
}
