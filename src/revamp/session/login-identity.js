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

// 操作建構器縮小 scope 欄位時，仍沿用原本的班級工作階段。
const boundClass = Symbol('班級工作階段')

export function withScopeLogin(scope, login) {
  const binding = login?.[boundClass]
  if (scope.clearGeneration == null && binding && binding.classId === scope.classId) {
    scope.clearGeneration = binding.clearGeneration
  }
  if (login && scope.clearGeneration && (binding?.classId !== scope.classId || binding.clearGeneration !== scope.clearGeneration)) {
    login = { ...login }
    Object.defineProperty(login, boundClass, { value: { classId: scope.classId, clearGeneration: scope.clearGeneration } })
  }
  if (login) Object.defineProperty(scope, 'login', { value: login })
  return scope
}
