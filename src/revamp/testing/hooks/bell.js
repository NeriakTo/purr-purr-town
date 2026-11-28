import { appStore } from '../../app/app-store.js'
import { buildBellModel } from '../../bell/bell-model.js'
import { publishBell } from '../../bell/bell-source.js'

export const name = 'bell'

export function create() {
  let currentScope = null
  const onTarget = () => {}

  appStore.subscribe(() => {
    const { scope, login } = appStore.getState()
    if (currentScope && (scope?.accountId !== currentScope.accountId || scope.classId !== currentScope.classId ||
        login?.accountId !== currentScope.accountId)) {
      currentScope = null
      publishBell(null)
    }
  })

  function seed(sample) {
    const scope = appStore.getCurrentClass()
    if (!scope) throw new Error('先進入測試班級')
    currentScope = scope
    publishBell({ scope, model: buildBellModel(scope, sample), onTarget })
  }
  return Object.freeze({ seed })
}
