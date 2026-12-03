import { useEffect, useRef, useState } from 'react'
import { appStore } from '../app/app-store.js'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { createOperation } from '../ops/index.js'
import { StorageError } from '../storage/queue-storage.js'
import { publishCommentChange } from './comment-data.js'
import { buildComments } from './comment-model.js'
import { createCommentReadCadence } from './comment-read-cadence.js'
import { generationEligible, generationErrors, generationOutcome, sameCommentTarget } from './comment-generation.js'

const online = () => getSyncRuntime()?.isConnectionReady() === true
const cadence = createCommentReadCadence({
  gas: typeof __PPT_GAS_URL__ !== 'undefined' && Boolean(__PPT_GAS_URL__),
  request: scope => getSyncRuntime()?.requestRead(scope) ?? false,
  getState: scope => getSyncRuntime()?.getReadState(scope),
  isVisible: () => document.visibilityState === 'visible' && online(),
})
const interrupted = { kind: 'interrupted' }
const unknownMessage = '已停止生成，請確認上一位的結果'

function awaitData(refresh, active, signal, inspect) {
  return new Promise(resolve => {
    let done = false
    let running = false
    let repeat = false
    const finish = outcome => {
      if (done) return
      done = true
      stop()
      signal.removeEventListener('abort', interrupt)
      resolve(outcome)
    }
    const interrupt = () => finish(interrupted)
    async function read() {
      if (running) { repeat = true; return }
      if (!active() || signal.aborted) { interrupt(); return }
      running = true
      do {
        repeat = false
        const current = await refresh()
        if (!active() || signal.aborted) { interrupt(); return }
        const outcome = current ? inspect(current) : { kind: 'unknown' }
        if (outcome) { finish(outcome); return }
      } while (repeat && !done)
      running = false
    }
    const stop = appStore.subscribeDataChanged(read)
    signal.addEventListener('abort', interrupt, { once: true })
    void read()
  })
}

async function requestGeneration({ db, scope, person, term, active }) {
  if (!active() || !online()) return null
  const created = await createOperation(db, scope, 'comment.request_generation', {
    student_id: person.id, semester: term, expect: person.expect,
  }, {
    now: Date.now,
    randomUUID() {
      if (!active() || !online()) throw new StorageError('LOGIN_REQUIRED', '操作已停止')
      return globalThis.crypto.randomUUID()
    },
    isConnectionReady: () => active() && online(),
  })
  if (created.kind !== 'created') return null
  publishCommentChange()
  return created.operation
}

const stateOf = (data, semester, id) => buildComments({ ...data, semester }).students.find(person => person.id === id)

export function useCommentGeneration({ db, scope, model, data, active, refresh, saveObservation, onLate, onRequest, openStopped, offline }) {
  const [disabled, setDisabled] = useState(false)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState(null)
  const [message, setMessage] = useState('')
  const [visible, setVisible] = useState(() => document.visibilityState === 'visible')
  const running = useRef(null)
  const demo = typeof __PPT_TEST_HOOKS__ !== 'undefined' && __PPT_TEST_HOOKS__ &&
    new URLSearchParams(window.location.search).get('demo') === '1'
  const semester = model?.semester
  const generating = model?.students.some(person => person.projected.generation_status === 'generating')

  useEffect(() => {
    const check = () => setVisible(document.visibilityState === 'visible')
    document.addEventListener('visibilitychange', check)
    return () => document.removeEventListener('visibilitychange', check)
  }, [])
  useEffect(() => {
    if (!(busy || generating) || !visible || offline || demo || disabled) return undefined
    return cadence.start(scope)
  }, [busy, generating, visible, offline, demo, disabled, scope, semester])
  useEffect(() => () => running.current?.controller.abort(), [semester])
  useEffect(() => {
    if (offline) running.current?.controller.abort()
  }, [offline])

  const showProgress = run => {
    if (run.batch && !run.stopped && active()) {
      setProgress({ finished: run.finished, remaining: run.remaining, current: run.current })
    }
  }

  async function stop() {
    const run = running.current
    if (!active() || !run || run.stopped) return
    run.stopped = true
    setProgress(null)
    const request = run.request ?? await run.inserting?.catch(() => null)
    if (!request) run.controller.abort()
    if (active()) openStopped({ finished: run.finished, remaining: run.remaining.length + (run.current && !request ? 1 : 0),
      person: request ? run.current : null, sent: run.sent })
  }

  async function launch(person, observation) {
    if (!active() || disabled || demo || !online() || !data || (data.writeReason || data.state.notCreated) || running.current || !semester) return
    const batch = !person
    const candidates = batch ? model.students.filter(item => generationEligible(item, true)) : [person]
    if (!candidates.length || !batch && !generationEligible(person, false, observation)) return
    const run = { controller: new AbortController(), batch, stopped: false, finished: 0, remaining: candidates,
      current: null, request: null, sent: false }
    const { signal } = run.controller
    const alive = () => active() && !signal.aborted && online()
    const sendable = () => alive() && !run.stopped
    const runtime = getSyncRuntime()
    const receipts = new Map()
    const stopReceipts = runtime?.subscribeReceipt(event => {
      if (event.accountId === scope.accountId && event.classId === scope.classId) receipts.set(event.op_id, event)
    })
    running.current = run
    setMessage('')
    setBusy(true)
    showProgress(run)
    try {
      if (!batch && !await saveObservation()) return
      for (const candidate of candidates) {
        if (!sendable()) break
        run.current = candidate
        run.remaining = run.remaining.slice(1)
        run.request = null
        run.sent = false
        showProgress(run)
        const target = { student_id: candidate.id, semester }
        const checked = await awaitData(refresh, alive, signal, snapshot => {
          if (snapshot.writeReason || snapshot.state.notCreated) return interrupted
          const current = stateOf(snapshot, semester, candidate.id)
          const writes = snapshot.queued.filter(op => op.type === 'comment.save' &&
            sameCommentTarget(op.payload, target) && Object.hasOwn(op.payload, 'observation'))
          if (writes.length) return null
          if (!batch && current?.confirmed.observation !== observation) return { kind: 'rejected' }
          if (!generationEligible(current, batch, current?.confirmed.observation) || current.expect.after_op) return { kind: 'ineligible' }
          return { kind: 'ready', current }
        })
        if (!sendable()) break
        if (checked.kind === 'ineligible' && batch) continue
        if (checked.kind !== 'ready') break
        run.inserting = requestGeneration({ db, scope, person: checked.current, term: semester, active: sendable })
        run.request = await run.inserting
        run.inserting = null
        if (!alive() || !run.request) break
        const request = run.request
        onRequest(request, checked.current.confirmed.comment ?? '', checked.current.expect.rev)
        const outcome = await awaitData(refresh, alive, signal, snapshot => {
          if (snapshot.attention.some(entry => entry.operation.op_id === request.op_id)) return { kind: 'rejected' }
          if (snapshot.queued.some(op => op.op_id === request.op_id)) return null
          const current = stateOf(snapshot, semester, candidate.id)
          const receipt = receipts.get(request.op_id)
          run.sent = Boolean(receipt || snapshot.stream.some(op => op.op_id === request.op_id))
          if (!snapshot.state.readSyncedSeq || snapshot.state.readSyncedSeq < snapshot.state.seenSeq) return null
          const result = generationOutcome(request, snapshot.stream, current?.confirmedRow, snapshot.state.readSyncedSeq, receipt)
          return result.kind !== 'waiting' ? { ...result, current, snapshot } : null
        })
        if (!active() || signal.aborted) break
        if (outcome.kind === 'done') {
          run.finished++
          onLate(candidate, semester, outcome, checked.current.expect)
        } else if (outcome.kind === 'failed') {
          setMessage(outcome.message)
        } else {
          if (outcome.kind === 'disabled') setDisabled(true)
          setMessage(outcome.message ?? (outcome.kind === 'unknown' ? unknownMessage : generationErrors.WALLE_FAILED))
          break
        }
        run.current = null
        showProgress(run)
        if (!batch || run.stopped) break
      }
    } catch {
      if (alive()) setMessage(generationErrors.WALLE_FAILED)
    } finally {
      stopReceipts?.()
      if (running.current === run) running.current = null
      if (active()) {
        setProgress(null)
        setBusy(false)
      }
    }
  }

  return { disabled: demo || disabled, busy, progress, message: demo ? generationErrors.WALLE_DISABLED : message, launch, stop }
}
