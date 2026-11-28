import { createElement } from 'react'
import { appStore, PAGES } from '../../app/app-store.js'
import { CONNECTION_DIALOG_TITLE } from '../../app/connection-dialog.js'
import { readCurrentSyncSummary } from '../../app/current-sync-summary.js'
import { closeDialog, dialogStack, openDialog } from '../../app/dialog-stack.js'
import { buildBellModel } from '../../bell/bell-model.js'
import { publishBell } from '../../bell/bell-source.js'
import { SEVEN_DAYS_MS } from '../../status/sync-rules.js'
import { deleteLocalLogin, listOperations } from '../../storage/queue-storage.js'
import { DEMO_SCOPE, studentIdOf } from '../demo/demo-class.js'
import '../bell-preview.css'

export const name = 'bell'

const MARKS = { changed: '剛被改過', replaced: '已取代' }
const TARGET_TITLES = {
  attention: CONNECTION_DIALOG_TITLE,
  student: '待確認',
  deferred: '待確認',
  login: '重新登入',
  pause: CONNECTION_DIALOG_TITLE,
  aged: CONNECTION_DIALOG_TITLE,
}

function shape(sample = {}) {
  const now = Date.now()
  return {
    ...sample, now,
    checkin: (sample.checkin ?? []).map(event => ({
      id: event.kind + '-' + event.seat,
      studentId: studentIdOf(event.seat),
      name: '測試' + String(event.seat).padStart(2, '0'),
      ...event,
    })),
    operations: (sample.queue ?? []).map(({ ageMs = 0, ...entry }) => ({
      ...DEMO_SCOPE, createdAt: now - ageMs, ...entry,
    })),
  }
}

function currentDemo() {
  const { scope, login } = appStore.getState()
  return scope?.accountId === DEMO_SCOPE.accountId && scope.classId === DEMO_SCOPE.classId &&
    login?.accountId === DEMO_SCOPE.accountId
}

function findCard(studentId) {
  return document.querySelector(`.ppt-plaza-card[data-ppt-student="${CSS.escape(studentId)}"]`)
}

function createCardPreview(onComplete) {
  const cards = new Map()
  let observer = null
  let requested = null
  let checkin = []
  let highlighted = null

  function sync() {
    for (const [card, entry] of cards) {
      if (card.isConnected && checkin.some(event => event.id === entry.event.id)) continue
      delete card.dataset.pptBellMark
      if (entry.description === null) card.removeAttribute('aria-describedby')
      else card.setAttribute('aria-describedby', entry.description)
      entry.label.remove()
      cards.delete(card)
    }
    for (const event of checkin) {
      const card = findCard(event.studentId)
      if (!card || cards.has(card)) continue
      const label = document.createElement('span')
      label.className = 'ppt-bell-preview-mark'
      label.textContent = MARKS[event.kind]
      label.id = 'ppt-bell-preview-' + event.studentId
      const description = card.getAttribute('aria-describedby')
      card.setAttribute('aria-describedby', [description, label.id].filter(Boolean).join(' '))
      card.dataset.pptBellMark = event.kind
      card.append(label)
      cards.set(card, { event, label, description })
    }

    if (requested) {
      const card = findCard(requested.studentId)
      if (!card) return
      if (highlighted) delete highlighted.dataset.pptBellLocated
      card.dataset.pptBellLocated = requested.kind
      highlighted = card
      requested = null
      card.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      card.focus({ preventScroll: true })
    }
    if (highlighted && (!highlighted.isConnected || !cards.has(highlighted))) {
      delete highlighted.dataset.pptBellLocated
      highlighted = null
    }
  }

  function onCardClick(event) {
    const card = event.target.closest('.ppt-plaza-card')
    const found = cards.get(card)
    if (!found) return
    event.stopPropagation()
    onComplete(found.event.id)
  }

  function show(events) {
    checkin = events
    if (events.length && !observer) {
      observer = new MutationObserver(sync)
      observer.observe(document.querySelector('.ppt-pages'), { childList: true, subtree: true })
      document.addEventListener('click', onCardClick, true)
    }
    if (!events.length && observer) {
      observer.disconnect()
      observer = null
      requested = null
      document.removeEventListener('click', onCardClick, true)
    }
    if (observer || cards.size) sync()
  }

  return {
    show,
    locate(row) {
      requested = row
      appStore.navigateTo(PAGES.work)
      sync()
    },
  }
}

export function create() {
  let data = null
  let target = null
  const cards = createCardPreview(id => {
    data.checkin = data.checkin.filter(event => event.id !== id)
    show()
  })

  appStore.subscribe(() => {
    if (data && !currentDemo()) {
      if (target) closeDialog(target.dialogId)
      target = null
      data = null
      cards.show([])
      publishBell(null)
    }
  })

  function onTarget(row, returnFocus) {
    if (row.studentId) {
      cards.locate(row)
      return
    }
    const operation = data.operations.find(entry => row.kind === 'pause' ? entry.status === 'paused' :
      row.kind === 'aged' && data.now - entry.createdAt > SEVEN_DAYS_MS)
    const dialogId = openDialog({
      title: TARGET_TITLES[row.kind],
      returnFocus,
      content: createElement('section', {
        'data-ppt-bell-target': row.kind,
        'data-ppt-bell-operation': operation?.id,
      }, row.text),
    })
    target = { dialogId, kind: row.kind, operation }
  }

  function show(events) {
    publishBell({ scope: DEMO_SCOPE, model: buildBellModel(DEMO_SCOPE, data), onTarget }, events)
    cards.show(data.checkin)
  }

  function set(sample, events = []) {
    if (!currentDemo()) throw new Error('先進入測試班級')
    data = shape(sample)
    show(events.length
      ? events.map(event => ({ id: event.id, rowId: data.checkin.find(entry => entry.kind === event.kind && (!event.seat || entry.seat === event.seat))?.id ?? event.kind }))
      : data.checkin.map(({ id }) => ({ id, rowId: id, baseline: true })))
  }

  function complete(kind) {
    if (target?.kind !== kind || dialogStack.getStack().at(-1)?.id !== target.dialogId) throw new Error('先開啟對應的處置段落')
    switch (kind) {
      case 'attention': data.issues--; break
      case 'student': data.student--; break
      case 'deferred': data.deferred--; break
      case 'login': data.login = false; break
      case 'pause':
      case 'aged': data.operations = data.operations.filter(operation => operation !== target.operation); break
    }
    target = null
    show()
  }

  return Object.freeze({
    seed: sample => set(sample),
    emit: (sample, events) => set(sample, events),
    complete,
    finishCheckin() { data.checkin = []; show() },
    async snapshot() {
      if (!currentDemo()) throw new Error('先進入測試班級')
      const { db, scope, syncInputs } = appStore.getState()
      const [records, summary] = await Promise.all([
        listOperations(db, scope),
        readCurrentSyncSummary(db, scope, { now: Date.now(), ...syncInputs }),
      ])
      return { records, summary }
    },
    switchClass() { appStore.setCurrentClass({ ...DEMO_SCOPE, classId: 'bell-preview-other-class' }) },
    async signOut() {
      if (!currentDemo()) throw new Error('先進入測試班級')
      await deleteLocalLogin(await appStore.whenDatabaseReady())
      appStore.notifyDataChanged()
    },
  })
}
