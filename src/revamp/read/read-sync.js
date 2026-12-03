import {
  getClassStateInTransaction, isCurrentClass, getLocalLogin, getLocalLoginInTransaction, runStorageTransaction, saveClassState, withRequestClass,
} from '../storage/queue-storage.js'
import {
  decodeReadResponse, invalidResponse, streams, validClasses, validClassRead, validCursorRead, validExport,
} from './read-response.js'
import { creationAwaitsServer } from '../storage/class-creation.js'
import { sameWorkspace, withScopeLogin } from '../session/login-identity.js'
import { validQuickTagsSnapshot } from '../comments/comment-quick-tags-cache.js'
import {
  completeFullRead, startClassList, storeClassList, storeClassListQuickTags, storeClassRead, storeCursorRead, storeExportForbidden, storeExportTime,
} from './read-storage.js'

const READ_PATH = '/api/v2/read/'
function sameReadSession(previous, current) {
  if (previous?.loggedInAt == null && current?.loggedInAt == null &&
      !previous?.workspaceId && !current?.workspaceId) {
    return previous?.accountId != null && previous.accountId === current?.accountId
  }
  return sameWorkspace(previous, current)
}

const DEFAULT_MAX_CURSOR_PAGES = 1000
const DAY_MS = 24 * 60 * 60 * 1000

export function isBackupOverdue(lastExportAt, nowMs) {
  if (!Number.isFinite(nowMs)) throw new TypeError('目前時間須為有限數字毫秒')
  const exportedAt = typeof lastExportAt === 'string' ? Date.parse(lastExportAt) : NaN
  return !Number.isFinite(exportedAt) || Math.floor((nowMs - exportedAt) / DAY_MS) > 7
}

export function notify(callback, event) {
  // 呼叫端的通知失敗不會改變已完成的交易或中止協調器。
  if (callback) void Promise.resolve().then(() => callback(event)).catch(() => {})
}

export function createReadSync({ db, transport, now, maxCursorPages = DEFAULT_MAX_CURSOR_PAGES, onDataUpdated }) {
  if (!Number.isSafeInteger(maxCursorPages) || maxCursorPages < 0) {
    throw new RangeError('游標頁數上限須為非負安全整數')
  }

  function withRead(scope, work, signal, classRequest = scope) {
    let sent = false
    let session = scope.login

    async function send(route, body, readSequence = false) {
      // 增量起點與權杖一起讀取，避免拿先前通知或快取的值送出。
      let login
      let statusRequest
      const exporting = route === 'export'
      if (scope.classId && (exporting || route === 'state' || readSequence)) {
        const snapshot = await runStorageTransaction(db, ['localLogin', 'classState'], 'readonly', async tx => ({
          login: await getLocalLoginInTransaction(tx),
          state: await getClassStateInTransaction(tx, scope),
        }), { signal: exporting ? signal : undefined })
        login = snapshot.login
        if (exporting && (snapshot.state.clearGeneration ?? 0) !== (scope.clearGeneration ?? 0)) return { kind: 'stopped' }
        if (creationAwaitsServer(snapshot.state)) return { kind: 'creation_pending' }
        const { readSyncedSeq = 0 } = snapshot.state
        statusRequest = snapshot.state.classStatusReadRequired
        if (route === 'class') route = readSyncedSeq === 0 || statusRequest || snapshot.state.classStatusConflict
          ? 'state' : 'changes'
        if (route === 'changes') body.since_seq = readSyncedSeq
      } else {
        login = await getLocalLogin(db)
      }
      if (signal?.aborted) return { kind: 'stopped' }
      if (!exporting && classRequest?.classId && !await isCurrentClass(db, classRequest)) return { kind: 'stopped' }
      if (signal?.aborted) return { kind: 'stopped' }
      if ((!login && sent) || (login && login.accountId !== scope.accountId) ||
          (session && !sameReadSession(session, login))) return { kind: 'account_changed' }
      if (typeof login?.token !== 'string' || !login.token || login.requiresLogin) {
        return { kind: 'login_required', ...(route === 'classes' && { token: login?.token }) }
      }

      let response
      session = login
      sent = true
      try {
        response = await transport.send(withRequestClass({ path: READ_PATH + route, token: login.token, bodyText: JSON.stringify(body) }, classRequest))
      } catch {
        response = { kind: 'lost' }
      }
      // 錯誤回應也可能在切換帳號後才抵達，不能拿來更新目前帳號的狀態。
      const current = await getLocalLogin(db)
      if (signal?.aborted) return { kind: 'stopped' }
      if (classRequest?.classId && !await isCurrentClass(db, classRequest)) return { kind: 'stopped' }
      if (signal?.aborted) return { kind: 'stopped' }
      if (!sameReadSession(login, current)) {
        return { kind: 'account_changed' }
      }
      const decoded = decodeReadResponse(response)
      if (scope.classId && decoded.kind === 'class_forbidden') {
        if (route === 'export') {
          const bound = withScopeLogin({ ...scope }, scope.login ?? login)
          await storeExportForbidden(db, bound, signal)
          if (signal?.aborted) return { kind: 'stopped' }
        } else {
          await saveClassState(db, withScopeLogin({ ...scope }, login), { accessDenied: true })
        }
        notify(onDataUpdated, scope)
      }
      if (decoded.kind === 'body') return { ...decoded, route, login, statusRequest }
      if (route === 'classes' && decoded.kind === 'login_required') return { ...decoded, token: login.token }
      return decoded
    }

    return work(send).catch(error => ['ACCOUNT_MISMATCH', 'LOGIN_REQUIRED', 'STALE_LOGIN'].includes(error?.code)
      ? { kind: 'account_changed' }
      : { kind: signal?.aborted || error?.code === 'STALE_CLASS' ? 'stopped' : 'storage_error' })
  }

  async function followCursors(send, scope, body, signal, statusRequest) {
    let pagesRead = 0
    for (const stream of streams) {
      const visited = new Set()
      let cursor = body[stream].next
      while (cursor !== null) {
        if (pagesRead >= maxCursorPages || visited.has(cursor)) return invalidResponse()
        visited.add(cursor)
        pagesRead++
        const page = await send('state', { class_id: scope.classId, cursor })
        if (page.kind !== 'body') return page
        if (!validCursorRead(page.body, stream) || visited.has(page.body.next)) return invalidResponse()
        await storeCursorRead(db, scope, page.body)
        cursor = page.body.next
      }
    }
    if (signal?.aborted) return { kind: 'stopped' }
    await completeFullRead(db, scope, body.class_seq, body.rows, statusRequest)
  }

  function readClassFrom({ accountId, classId, clearGeneration, login, fullClassStatus }, route, signal) {
    const scope = withScopeLogin({ accountId, classId, clearGeneration }, login)
    return withRead(scope, async send => {
      const mode = fullClassStatus ? 'state' : route
      const response = await send(mode, { class_id: classId }, mode !== 'state')
      if (response.kind !== 'body') return response
      const { body } = response
      if (response.route === 'changes' && typeof body?.full !== 'boolean') return invalidResponse()
      const hasPages = response.route === 'state' || body.full
      if (!validClassRead(body, hasPages)) return invalidResponse()

      const requestScope = withScopeLogin({ accountId, classId, clearGeneration }, response.login?.loggedInAt != null || response.login?.workspaceId ? response.login : null)
      await storeClassRead(db, requestScope, body, hasPages)
      if (hasPages) {
        const failure = await followCursors(send, requestScope, body, signal, response.statusRequest)
        if (failure) return failure
      }
      if (signal?.aborted) return { kind: 'stopped' }
      const resolvedMode = hasPages ? 'full' : 'incremental'
      notify(onDataUpdated, { accountId, classId, mode: resolvedMode, ...(clearGeneration && { clearGeneration }) })
      return { kind: 'success', mode: resolvedMode, classSeq: body.class_seq }
    }, signal)
  }

  return {
    readClass: (scope, { signal } = {}) => readClassFrom(scope, 'class', signal),
    readFull: scope => readClassFrom(scope, 'state'),
    readChanges: scope => readClassFrom(scope, 'changes'),
    async readClasses(accountId, { signal, scope, login: expectedLogin, reportQuickTags = false, quickTagsOnly = false } = {}) {
      if (signal?.aborted) return { kind: 'stopped' }
      try {
        const { login, snapshots } = quickTagsOnly
          ? { login: await getLocalLogin(db) }
          : await startClassList(db, accountId, scope, expectedLogin, signal)
        return withRead(withScopeLogin({ accountId }, scope?.login ?? expectedLogin ?? login), async send => {
          if (scope && !await isCurrentClass(db, scope)) return { kind: 'stopped' }
          const response = await send('classes', {})
          if (response.kind !== 'body') return response
          if (!validClasses(response.body)) return invalidResponse()
          const { classes, server_time, comment_quick_tags } = response.body
          const quickTags = validQuickTagsSnapshot(comment_quick_tags) ? comment_quick_tags : undefined
          if (quickTagsOnly) {
            const stored = await storeClassListQuickTags(db, accountId, response.login, scope, quickTags, signal)
            return stored ? { kind: 'success', mode: 'classes', quickTagsConfirmed: quickTags !== undefined }
              : { kind: signal?.aborted ? 'stopped' : 'account_changed' }
          }
          const result = await storeClassList(db, accountId, classes, now(), response.login, signal, snapshots, scope, server_time, quickTags)
          if (!result) return { kind: signal?.aborted ? 'stopped' : 'account_changed' }
          return { kind: 'success', mode: 'classes', ...result,
            ...(reportQuickTags && { quickTagsConfirmed: quickTags !== undefined }) }
        }, signal, scope)
      } catch {
        return { kind: signal?.aborted ? 'stopped' : 'storage_error' }
      }
    },
    exportClass({ accountId, classId, clearGeneration, login }, { signal } = {}) {
      const scope = withScopeLogin({ accountId, classId, clearGeneration }, login)
      return withRead(scope, async send => {
        const response = await send('export', { class_id: classId })
        if (response.kind !== 'body') return response
        if (!validExport(response.body, classId)) return invalidResponse()
        const bound = withScopeLogin({ ...scope }, scope.login ?? response.login)
        await storeExportTime(db, bound, response.body, signal)
        return signal?.aborted ? { kind: 'stopped' } : { kind: 'success', mode: 'export', backup: response.body }
      }, signal)
    },
  }
}
