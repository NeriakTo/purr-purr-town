import { createElement } from 'react'
import { appStore } from '../../app/app-store.js'
import { openDialog } from '../../app/dialog-stack.js'
import { enterClass } from '../../app/entry-page.js'
import ReadErrorBoundary from '../../app/ReadErrorBoundary.jsx'
import { createOperation } from '../../ops/index.js'
import { getLocalLogin, requestResult, runStorageTransaction, saveLocalLogin } from '../../storage/queue-storage.js'
import { DEMO_SCOPE, studentIdOf } from '../demo/demo-class.js'
import { studentModeMount } from '../student-mode-mount.js'

export const name = 'v33'
export const DEMO_FAULT = '測試01：渲染故障'
let studentFault = false

export function V33RenderFault({ message = DEMO_FAULT }) {
  throw new Error(message)
}
V33RenderFault.displayName = 'V33RenderFault'

export const hasStudentFault = () => studentFault

export function create() {
  const db = appStore.whenDatabaseReady
  return Object.freeze({
    enter: (scope = DEMO_SCOPE) => enterClass(scope),
    refresh: appStore.notifyDataChanged,
    async drafts() {
      return runStorageTransaction(await db(), 'checkInDrafts', 'readonly',
        tx => requestResult(tx.objectStore('checkInDrafts').getAll()))
    },
    async login() {
      return (await getLocalLogin(await db())) ?? null
    },
    async changeAccount() {
      const deviceDb = await db()
      const login = await getLocalLogin(deviceDb)
      await saveLocalLogin(deviceDb, { ...login, accountId: '00000000-0000-4000-8000-00000000a002' })
      appStore.notifyDataChanged()
    },
    async queue(type, input) {
      const result = await createOperation(await db(), DEMO_SCOPE, type, { assignee_ids: [studentIdOf(1)], ...input },
        { now: Date.now, randomUUID: () => globalThis.crypto.randomUUID() })
      if (result.kind !== 'created') throw new Error(`測試操作沒有入列：${result.kind}`)
      appStore.notifyDataChanged()
      return result.operation.op_id
    },
    renderFault(message) {
      return openDialog({
        title: '測試01',
        content: createElement(ReadErrorBoundary, null, createElement(V33RenderFault, { message })),
      })
    },
    studentFault() {
      studentFault = true
      studentModeMount.enter({})
    },
  })
}
