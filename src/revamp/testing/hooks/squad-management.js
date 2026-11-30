import { createElement } from 'react'
import { appStore } from '../../app/app-store.js'
import { closeDialog, openDialog } from '../../app/dialog-stack.js'
import SquadManagement from '../../squad-management/SquadManagement.jsx'
import { squadSnapshot } from '../../squad-management/squad-model.js'
import { saveClassState } from '../../storage/queue-storage.js'
import { DEMO_ROWS } from '../demo/demo-class.js'

export const name = 'squadManagement'

export function create() {
  return Object.freeze({
    preview({ rows = DEMO_ROWS, loading = false, notCreated = false, pending = false, rejected = false } = {}) {
      const close = () => closeDialog(id)
      const id = openDialog({
        title: '小隊管理', size: 'L', key: 'preview:squads',
        content: createElement(SquadManagement, {
          snapshot: loading ? undefined : squadSnapshot(rows),
          close, notCreated, pending, rejectionKey: rejected ? 'fake-rejection' : '', save: () => ({ kind: 'created' }),
        }),
      })
      return id
    },
    async openConnected() {
      const { openSquadManagement } = await import('../../squad-management/open-squad-management.js')
      return openSquadManagement()
    },
    async setNotCreated(notCreated) {
      const { db, scope } = appStore.getState()
      await saveClassState(db, scope, { notCreated })
      appStore.notifyDataChanged()
    },
  })
}
