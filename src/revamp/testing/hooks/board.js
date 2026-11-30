import { appStore } from '../../app/app-store.js'
import { setBoardPreview } from '../../board/board-preview.js'
import { formatDeviceDate, machineDate } from '../../map/today.js'
import { storeClassRead } from '../../read/read-storage.js'
import { getLocalLogin, saveLocalLogin } from '../../storage/queue-storage.js'

export const name = 'board'

function openSample(sample) {
  const { scope } = appStore.getState()
  const date = machineDate(formatDeviceDate(new Date()))
  let data = {
    jobs: [{ id: 'work', title: '測試職務', salary: 100 }],
    jobId: null,
    roster: [],
    notes: [],
    activity: [],
    paid: {},
    pendingPay: false,
    ...sample,
  }

  function update(patch) {
    if (appStore.getState().scope !== scope || machineDate(formatDeviceDate(new Date())) !== date) return
    data = { ...data, ...patch }
    setBoardPreview({ scope, date, data, actions })
  }

  function publishNotes(notes, entry) {
    update({ notes, activity: [...data.activity.filter(item => item.id !== entry.id), entry] })
  }

  const actions = {
    createJob() {
      const job = { id: 'duty', title: '值日生', salary: 100 }
      update({ jobs: [...data.jobs, job], jobId: job.id })
    },
    selectJob: jobId => update({ jobId }),
    setRoster(roster) {
      update({ roster })
      return { kind: 'created' }
    },
    pay: () => update({ pendingPay: true }),
    addNote(text) {
      const id = globalThis.crypto.randomUUID()
      publishNotes([...data.notes, { id, text, color: 0, rotation: 0 }], { id, kind: 'adding' })
      return { kind: 'created' }
    },
    saveNote(id, { text, color }) {
      const before = data.notes.find(note => note.id === id)
      publishNotes(data.notes.map(note => note.id === id ? { ...note, text, color } : note), { id, kind: 'saving', before })
      return { kind: 'created' }
    },
    removeNote(id) {
      const note = data.notes.find(note => note.id === id)
      publishNotes(data.notes.filter(item => item.id !== id), { id, kind: 'removing', text: note.text })
      return { kind: 'created' }
    },
  }
  update({})
  return {
    settleAnnouncement(id, confirmedText) {
      const entry = data.activity.find(item => item.id === id)
      if (entry?.kind === 'removing') publishNotes(data.notes, { id, kind: 'removed' })
      if (entry?.kind === 'adding' || entry?.kind === 'saving') {
        if (entry.before && confirmedText !== undefined) {
          publishNotes(data.notes.map(note => note.id === id ? { ...entry.before, text: confirmedText } : note), { id, kind: 'conflict' })
        } else {
          publishNotes(data.notes, { id, kind: 'saved' })
        }
      }
    },
    settlePay() {
      if (!data.pendingPay) return
      const salary = data.jobs.find(job => job.id === data.jobId).salary
      const paid = { ...data.paid }
      for (const id of data.roster) {
        if (!Object.hasOwn(paid, id)) paid[id] = salary
      }
      update({ pendingPay: false, paid })
    },
  }
}

export function create() {
  let sample
  return Object.freeze({
    async loadConfirmed({ scope = appStore.getState().scope, rows, operations = [], transactions = [],
      legacyEffects = [], class_seq = 1, token }) {
      const db = await appStore.whenDatabaseReady()
      if (token) await saveLocalLogin(db, { ...await getLocalLogin(db), token })
      await storeClassRead(db, scope, { rows, operations, transactions, class_seq,
        legacy_effects: legacyEffects, payroll: [], agent_batches: [] }, false)
      appStore.notifyDataChanged()
    },
    enterScope(scope) {
      appStore.setCurrentClass(scope)
      appStore.navigateTo('work')
    },
    seed(input) { sample = openSample(input) },
    settlePay() { sample?.settlePay() },
    settleAnnouncement(id, confirmedText) { sample?.settleAnnouncement(id, confirmedText) },
  })
}
