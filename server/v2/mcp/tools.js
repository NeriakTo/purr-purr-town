import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { readClassSnapshot, readQuery } from '../db.js'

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
const studentMarker = row => [row.seat_number, row.student_id]

const pages = {
  get_comments: {
    sql: 'SELECT * FROM ppt_agent.mcp_read_comments($1, $2, $3, $4, $5, $6, $7)',
    resultKey: 'comments',
    marker: studentMarker,
    filters: ({ semester, student_id = null }) => [semester, student_id],
  },
  get_students: {
    sql: 'SELECT * FROM ppt_agent.mcp_get_students($1, $2, $3, $4, $5)',
    resultKey: 'students',
    marker: studentMarker,
  },
  get_rules: {
    sql: 'SELECT * FROM ppt_agent.mcp_get_rules($1, $2, $3, $4)',
    resultKey: 'rules',
    marker: row => [row.rule_id],
  },
  get_tasks_and_submissions: {
    sql: 'SELECT * FROM ppt_agent.mcp_get_tasks_and_submissions($1, $2, $3, $4, $5)',
    resultKey: 'tasks_and_submissions',
    marker: row => [row.task_id, row.student_id],
  },
}

const tools = [
  {
    name: 'list_classes',
    description: '列出已授權班級、班級狀態及學期。',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  },
  {
    name: 'get_comments',
    description: '讀取已同步的單人評語或全班在籍名冊與評語。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['class_id', 'semester'],
      properties: { ...pageProperties, semester: text, student_id: text },
    },
  },
  { name: 'get_students', description: '按座號讀取班級名冊與分組。', inputSchema: pageSchema },
  { name: 'get_rules', description: '讀取手動點數規則、點數與現行版本。', inputSchema: pageSchema },
  { name: 'get_tasks_and_submissions', description: '逐列讀取作業及學生繳交狀態。', inputSchema: pageSchema },
]

export function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function validArguments({ required = [], properties }, args) {
  return isObject(args) && required.every(key => Object.hasOwn(args, key))
    && Object.entries(args).every(([key, value]) => {
      if (!Object.hasOwn(properties, key)) return false
      const rule = properties[key]
      if (rule.type === 'integer') return Number.isInteger(value) && value >= rule.minimum && value <= rule.maximum
      return typeof value === 'string' && value.length >= rule.minLength && new RegExp(rule.pattern, 'u').test(value)
    })
}

function toolError(text) {
  return { isError: true, content: [{ type: 'text', text }] }
}

function toolResult(data) {
  return { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data }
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
    if (Buffer.byteLength(JSON.stringify({ jsonrpc: '2.0', id, result: candidate })) > maxResponseBytes) {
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
    if (!validArguments(tool.inputSchema, args)) return toolError('工具參數不合法')
    const page = pages[tool.name]
    if (page) return getPage(tool.name, page, token, args, id)
    try {
      const { rows } = await readQuery(pool, 'SELECT * FROM ppt_agent.mcp_list_classes($1)', [token.hash])
      return toolResult({ classes: rows })
    } catch (error) {
      if (error.sqlState === '42501') return toolError(classForbidden)
      throw error
    }
  }

  return { list: tools, findTool, call }
}
