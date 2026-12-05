import { isIP } from 'node:net'
import Fastify from 'fastify'
import { authenticateToken } from './tokens.js'
import { createMcpTools, isObject } from './tools.js'

const versions = ['2025-11-25', '2025-06-18', '2025-03-26']
const defaultVersion = '2025-03-26'
const methodNames = new Set(['initialize', 'notifications/initialized', 'ping', 'tools/list', 'tools/call'])
const versionMismatch = '不支援的 MCP 協定版本'
const invalidRequest = '無效的 JSON-RPC 訊息'
const minuteMs = 60_000
const authFailureLimit = 30

function rateCheck(clock) {
  const windows = new Map()
  let nextSweep = 0

  return function retryAfter(tokenId) {
    const now = clock()
    const cutoff = now - 60_000
    if (now >= nextSweep) {
      for (const [id, times] of windows) {
        if (times.at(-1) <= cutoff) windows.delete(id)
      }
      nextSweep = now + 60_000
    }
    const times = (windows.get(tokenId) ?? []).filter(time => time > cutoff)
    if (times.length >= 60) return Math.ceil((times[0] - cutoff) / 1000)
    times.push(now)
    windows.set(tokenId, times)
    return 0
  }
}

function rpcError(reply, status, code, message, id = null) {
  reply.request.mcpCode = status === 200 ? code : status
  return reply.code(status).send({ jsonrpc: '2.0', id, error: { code, message } })
}

function validId(id) {
  return typeof id === 'string' || Number.isFinite(id)
}

function rpcMessage(body) {
  if (!isObject(body) || body.jsonrpc !== '2.0') return undefined
  const hasId = Object.hasOwn(body, 'id')
  if (Object.hasOwn(body, 'method')) {
    if (typeof body.method !== 'string' || !body.method || (hasId && !validId(body.id))) return undefined
    return hasId ? 'request' : 'notification'
  }
  if (!hasId) return undefined
  const hasResult = Object.hasOwn(body, 'result')
  const hasError = Object.hasOwn(body, 'error')
  if (hasResult === hasError) return undefined
  if (validId(body.id) || (hasError && body.id === null)) return 'response'
}

export function buildMcpApp({ pool, logger, clock = () => performance.now() }) {
  const app = Fastify({
    bodyLimit: 64 * 1024,
    exposeHeadRoutes: false,
    onProtoPoisoning: 'ignore',
    onConstructorPoisoning: 'ignore',
  })
  const tools = createMcpTools(pool)
  const retryAfter = rateCheck(clock)
  // The process has one private MCP listener, so all callers share this window.
  let authWindow = { endsAt: 0, failures: 0 }
  let pendingAuth = 0
  let authProgress

  function currentAuthWindow(now) {
    if (now >= authWindow.endsAt) {
      authWindow = { endsAt: now + minuteMs - now % minuteMs, failures: 0 }
    }
    return authWindow
  }

  app.decorateRequest('mcpToken', null)
  app.decorateRequest('mcpMethod', null)
  app.decorateRequest('mcpCode', null)
  app.decorateRequest('mcpRequestId', null)

  // https://modelcontextprotocol.io/specification/2025-11-25/basic/transports#security-warning
  app.addHook('onRequest', async (request, reply) => {
    if (request.routeOptions.url !== '/mcp') return
    reply.header('Cache-Control', 'no-store')
    if (Object.hasOwn(request.headers, 'origin')) return rpcError(reply, 403, -32600, '禁止 Origin 標頭')

    while (true) {
      const now = clock()
      const window = currentAuthWindow(now)
      if (window.failures > authFailureLimit) {
        reply.header('Retry-After', Math.ceil((window.endsAt - now) / 1000))
        return rpcError(reply, 429, -32600, '超過權杖驗證失敗上限')
      }
      if (window.failures + pendingAuth <= authFailureLimit) break

      // Wait for a reserved slot to resolve before deciding whether the limit was reached.
      authProgress ??= Promise.withResolvers()
      await authProgress.promise
    }

    // Reserve a slot before awaiting PostgreSQL so parallel retries cannot overrun the limit.
    pendingAuth++
    let token
    try {
      token = await authenticateToken(pool, request.headers.authorization)
      if (!token) currentAuthWindow(clock()).failures++
    } finally {
      pendingAuth--
      authProgress?.resolve()
      authProgress = undefined
    }
    if (!token) {
      reply.header('WWW-Authenticate', 'Bearer')
      return rpcError(reply, 401, -32600, '需要有效的 Bearer 權杖')
    }

    request.mcpToken = token
    const retrySeconds = retryAfter(token.token_id)
    if (retrySeconds) {
      reply.header('Retry-After', retrySeconds)
      return rpcError(reply, 429, -32600, '超過權杖用量上限')
    }
    if (request.method !== 'POST') {
      return rpcError(reply.header('Allow', 'POST'), 405, -32600, '僅接受 POST')
    }
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] ?? '')) {
      return rpcError(reply, 415, -32600, '需要 application/json')
    }
  })

  app.addHook('onResponse', async (request, reply) => {
    logger?.info({
      token_id: request.mcpToken?.token_id ?? null,
      method: request.mcpMethod ?? (request.routeOptions.url === '/mcp' ? request.method : 'unknown'),
      code: request.mcpCode ?? reply.statusCode,
      elapsed_ms: reply.elapsedTime,
    })
  })

  app.setErrorHandler((error, request, reply) => {
    if (error.statusCode === 413) return rpcError(reply, 413, -32600, '請求本文超過 64 KiB')
    if (error.statusCode === 415) return rpcError(reply, 415, -32600, '需要 application/json')
    if (error.statusCode === 400) return rpcError(reply, 400, -32700, '無法解析 JSON 本文')
    if (error.code === 'SERVER_BUSY') return rpcError(reply, 503, -32603, '服務忙碌', request.mcpRequestId)
    return rpcError(reply, 500, -32603, '服務發生錯誤', request.mcpRequestId)
  })

  // MCP Basic / Transports / Sending Messages (no SSE) and Session Management (stateless).
  async function handlePost(request, reply) {
    const message = request.body
    const kind = rpcMessage(message)
    if (!kind) return rpcError(reply, 400, -32600, invalidRequest)

    const { method, params, id } = message
    request.mcpMethod = kind === 'response' ? 'response' : methodNames.has(method) ? method : 'unknown'

    // Basic / Transports / Protocol Version Header: stateless fallback for a missing header.
    const header = request.headers['mcp-protocol-version'] ?? defaultVersion
    if (method !== 'initialize' && !versions.includes(header)) {
      return rpcError(reply, 400, -32600, versionMismatch, kind === 'request' ? id : null)
    }
    if (kind !== 'request') return reply.code(202).send()
    request.mcpRequestId = id
    if (params !== undefined && !isObject(params)) return rpcError(reply, 200, -32602, '無效的協定參數', id)

    let result
    switch (method) {
      // https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle#initialization
      case 'initialize': {
        const requested = params?.protocolVersion
        if (typeof requested !== 'string' || !requested) return rpcError(reply, 200, -32602, '缺少協定版本', id)
        result = {
          protocolVersion: versions.includes(requested) ? requested : versions[0],
          capabilities: { tools: {} },
          serverInfo: { name: 'purr-purr-town', version: '1.0.0' },
        }
        break
      }
      case 'ping':
        result = {}
        break
      // https://modelcontextprotocol.io/specification/2025-11-25/server/tools#protocol-messages
      case 'tools/list':
        result = { tools: tools.list }
        break
      case 'tools/call': {
        const tool = tools.findTool(params?.name)
        if (!tool) return rpcError(reply, 200, -32602, '未知的工具', id)
        request.mcpMethod = tool.name
        const args = Object.hasOwn(params, 'arguments') ? params.arguments : {}
        result = await tools.call(tool, request.mcpToken.class_ids, args, id)
        if (result.isError) request.mcpCode = 'TOOL_ERROR'
        break
      }
      default:
        return rpcError(reply, 200, -32601, '未知的方法', id)
    }
    return reply.send({ jsonrpc: '2.0', id, result })
  }

  app.route({ method: ['POST', 'GET', 'DELETE'], url: '/mcp', handler: handlePost })

  return app
}

export async function startMcpListener(app, { pool, env = process.env }) {
  const host = env.PPT_V2_MCP_HOST
  const configuredPort = env.PPT_V2_MCP_PORT
  const port = Number(configuredPort)
  if ((!isIP(host ?? '') && host !== 'localhost') || !/^[0-9]{1,5}$/.test(configuredPort ?? '')
    || port < 1 || port > 65535 || port === Number(env.PPT_V2_PORT)) {
    app.log.info({ code: 'MCP_DISABLED' })
    return
  }

  const mcp = buildMcpApp({ pool, logger: app.log })
  try {
    await mcp.listen({ host, port })
  } catch {
    await mcp.close()
    app.log.error({ code: 'MCP_LISTEN_FAILED' })
    return
  }
  app.addHook('preClose', () => mcp.close())
}
