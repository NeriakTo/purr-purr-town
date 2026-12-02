import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { NestedActions, NestedButton } from '../nested/NestedActions.jsx'
import { createUseItem } from '../ops/index.js'
import { usePassportData, usePassportOffline, usePassportSettlements, writePassport } from './passport-data.js'
import { inventoryOutcome } from './passport-model.js'

export default function PassportUse({ db, scope, studentId, item, setBlocked, close }) {
  const [attempt, setAttempt] = useState(null)
  const [failure, setFailure] = useState(null)
  const data = usePassportData(db, scope, studentId, failure)
  const events = usePassportSettlements(scope)
  const [expired, setExpired] = useState(false)
  const [busy, setBusy] = useState(false)
  const inFlight = useRef(false)
  const offline = usePassportOffline()
  const id = item.key.item_id
  const name = item.value.product_name
  const pending = data?.queue.find(row => row.type === 'inventory.use' && row.payload.item_id === id)
  const operation = attempt ?? pending
  const event = events[operation?.op_id]
  const phase = inventoryOutcome(data, operation, event, Boolean(attempt) && !expired && !offline)
  const attention = data?.attention.find(row => row.op_id === operation?.op_id)
  const locked = Boolean(data?.writeReason || data?.state.notCreated)
  const waiting = busy || phase === 'processing'
  useLayoutEffect(() => { setBlocked(waiting) }, [setBlocked, waiting])
  useEffect(() => {
    if (!attempt) return undefined
    const timer = setTimeout(() => setExpired(true), 15000)
    return () => clearTimeout(timer)
  }, [attempt])
  useEffect(() => {
    if (phase === 'rejected') getSyncRuntime()?.requestRead(scope)
  }, [phase, scope])
  const authority = data?.confirmed.find(row => row.entity === 'inventory_item' && row.key.item_id === id)
  const foreignUsed = phase === 'rejected' && attention?.code === 'ITEM_ALREADY_USED'
  const unavailable = !operation && authority?.value?.status !== 'held' && data
  const offlineMessage = offline || failure === 'connection_required'
  const classUnavailable = locked || failure === 'not_created'

  async function submit() {
    if (!data || locked || offline || operation || inFlight.current) return
    inFlight.current = true
    setBlocked(true)
    setBusy(true)
    setFailure(null)
    const result = await writePassport({
      db, scope, studentId, requiresConnection: true, single: createUseItem,
      plan(snapshot) {
        const duplicate = snapshot.queue.some(row => row.type === 'inventory.use' && row.payload.item_id === id)
        if (duplicate) return { kind: 'busy' }
        const held = snapshot.confirmed.find(row => row.entity === 'inventory_item' && row.key.item_id === id &&
          row.value?.student_id === studentId && row.value?.status === 'held' && !row.incomplete)
        return held ? { kind: 'ready', items: [{ type: 'inventory.use', input: { item_id: id } }] } : { kind: 'changed' }
      },
    })
    if (result.kind === 'created') setAttempt(result.operations[0])
    else setFailure(result.kind)
    inFlight.current = false
    setBusy(false)
  }

  let message = '確定要核銷「' + name + '」嗎？'
  let detail = '收到完成才從背包移除'
  if (waiting) {
    message = '處理中，等伺服器回覆'
    detail = null
  } else if (phase === 'committed') {
    message = '已核銷，' + name + '已從背包移除'
    detail = null
  } else if (phase === 'rejected' || unavailable) {
    message = foreignUsed ? '沒有核銷：這個道具已經用掉了' : '沒有核銷'
    detail = foreignUsed && authority?.value?.status === 'used' ? '背包已照伺服器的資料更新' : null
  } else if (phase === 'confirming') {
    message = '結果確認中'
    detail = authority?.value?.status === 'held' ? '還不知道有沒有核銷，道具先留在背包' : null
  } else if (classUnavailable) {
    message = '沒有核銷'
    detail = null
  } else if (offlineMessage) {
    message = '離線時不能核銷，連線後再按'
    detail = null
  } else if (failure && failure !== 'busy') {
    message = '沒有核銷'
    detail = '道具仍在背包'
  }

  const confirmation = phase === 'confirm' && !unavailable && !classUnavailable
  return (
    <div className="ppt-passport-use">
      <div role="status"><p>{message}</p>{detail && <p>{detail}</p>}</div>
      {data?.writeReason && <p>{data.writeReason}</p>}
      <NestedActions>
        <NestedButton disabled={waiting} onClick={close}>{confirmation ? '取消' : '關掉'}</NestedButton>
        {confirmation && <NestedButton disabled={waiting || !data || locked || offline} primary onClick={submit}>核銷</NestedButton>}
      </NestedActions>
    </div>
  )
}
