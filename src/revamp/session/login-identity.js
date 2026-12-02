export function sameLogin(left, right) {
  return left?.accountId === right?.accountId && left?.token === right?.token &&
    left?.loggedInAt === right?.loggedInAt && left?.workspaceId === right?.workspaceId
}

export function sameWorkspace(left, right) {
  if (!left || !right || left.accountId !== right.accountId) return false
  return left.workspaceId ? left.workspaceId === right.workspaceId : sameLogin(left, right)
}

export function withScopeLogin(scope, login) {
  if (login) Object.defineProperty(scope, 'login', { value: login })
  return scope
}
