import { appStore } from '../../app/app-store.js'
import { buildBellModel } from '../../bell/bell-model.js'
import { publishBell } from '../../bell/bell-source.js'
import { subscribeCheckinEvents } from '../../checkin/checkin-events.js'
import { readCheckin } from '../../checkin/checkin-storage.js'

export const name = 'checkin'

export function create() {
  const events = new Map()
  let handoffs = []
  let connected = false
  let previousScope = null
  function renderBell() {
    const scope = appStore.getState().scope
    if (!scope) return
    const checkin = [...events.values()]
    const model = buildBellModel(scope, { checkin })
    const text = row => events.has(row.id) ? { ...row, text: events.get(row.id).text } : row
    publishBell({
      scope,
      model: { ...model, rows: model.rows.map(text), eventRows: model.eventRows.map(text) },
      onTarget: (row, trigger) => { if (!events.get(row.id)?.locate()) trigger.focus() },
    })
  }
  appStore.subscribe(() => {
    const scope = appStore.getState().scope
    if (!previousScope || previousScope === scope) {
      previousScope = scope
      return
    }
    previousScope = scope
    events.clear()
    handoffs = []
    if (connected) publishBell(null)
  })
  subscribeCheckinEvents(event => {
    if (event.kind === 'completed') {
      handoffs.push(event)
      return
    }
    events.set(event.id, event)
    if (connected) renderBell()
  })
  return Object.freeze({
    connectBell() { connected = true; renderBell() },
    events: () => [...events.values()].map(({ locate, ...event }) => ({ ...event, locatable: typeof locate === 'function' })),
    handoffs: () => handoffs,
    async drafts() {
      const { db, scope } = appStore.getState()
      const { drafts } = await readCheckin(db, scope)
      return [...drafts.values()].map(({ taskId, generation, marks, excludedGroups, changes, choice }) =>
        ({ taskId, generation, marks: [...marks], excludedGroups: [...excludedGroups], changes: [...changes.keys()], choice }))
    },
  })
}
