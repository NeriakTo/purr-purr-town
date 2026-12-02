export function sameLogin(left, right) {
  return left?.accountId === right?.accountId && left?.token === right?.token &&
    left?.loggedInAt === right?.loggedInAt && left?.workspaceId === right?.workspaceId
}

export function sameWorkspace(left, right) {
  if (!left || !right || left.accountId !== right.accountId) return false
  if (left.workspaceId || right.workspaceId) return left.workspaceId === right.workspaceId
  if (Number.isFinite(left.loggedInAt)) return left.loggedInAt === right.loggedInAt
  return sameLogin(left, right)
}

export function withScopeLogin(scope, login) {
  if (login) Object.defineProperty(scope, 'login', { value: login })
  return scope
}
