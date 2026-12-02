import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { getSyncRuntime } from '../app/sync-runtime-browser.js'
import { NestedActions, NestedButton } from '../nested/NestedActions.jsx'
import { digits } from '../passport/passbook-model.js'
import { usePassportSettlements } from '../passport/passport-data.js'
import { submitPurchase, useShopConnection, useShopData, useShopOffline } from './shop-data.js'
import { buildShop, confirmedPurchaseBalance, purchaseOutcome, rejectionMessage, shopAvailability } from './shop-model.js'

const localFailures = {
  changed: '商品或村民資料已更新',
  price_changed: '價格已變更，請重新選擇商品',
  price_unavailable: '目前無法確認價格或餘額',
  sold_out: '沒有買成：這個商品剛好賣完了',
  insufficient: '沒有買成：點數不足',
  not_created: '這個班沒有建成，不能再記',
  connection_required: '連線確認後才能購買',
  connection_check_failed: '連線確認後才能購買',
}

export default function ShopPurchase({ context, buyer, product, baseName, close, setBlocked, setWaitingId }) {
  const { db, scope } = context
  const [attempt, setAttempt] = useState(null)
  const data = useShopData(db, scope, attempt?.op_id)
  const offline = useShopOffline()
  const connected = useShopConnection(scope)
  const events = usePassportSettlements(scope)
  const [failure, setFailure] = useState(null)
  const [busy, setBusy] = useState(false)
  const [expired, setExpired] = useState(false)
  const inFlight = useRef(false)
  const statusRef = useRef(null)
  const unavailable = data?.writeReason || shopAvailability(data, offline, connected)
  const phase = purchaseOutcome(data, attempt, events[attempt?.op_id], !expired && !offline)
  const waiting = busy || phase === 'processing'
  const confirming = !attempt && !failure
  const balance = phase === 'committed' ? confirmedPurchaseBalance(data, attempt) : null
  const model = useMemo(() => data && buildShop(data.confirmed), [data])
  const actualProduct = model?.products.find(row => row.id === product.id)
  const actualBuyer = model?.students.find(row => row.id === buyer.id)
  const attention = data?.attention.find(row => row.op_id === attempt?.op_id)
  const unchanged = actualProduct?.stock === product.stock && actualBuyer?.balance === buyer.balance

  useLayoutEffect(() => {
    setBlocked(waiting)
    setWaitingId(waiting ? attempt?.op_id ?? null : null)
    if (waiting && !statusRef.current.closest('[inert]')) statusRef.current.focus({ preventScroll: true })
  }, [attempt, setBlocked, setWaitingId, waiting])

  useEffect(() => {
    if (!attempt) return undefined
    const timer = setTimeout(() => setExpired(true), 15000)
    return () => clearTimeout(timer)
  }, [attempt])

  useEffect(() => {
    if (phase === 'rejected') getSyncRuntime()?.requestRead(scope)
  }, [phase, scope])

  async function submit() {
    if (inFlight.current || !data || unavailable || !confirming) return
    inFlight.current = true
    setBlocked(true)
    setBusy(true)
    const result = await submitPurchase(db, scope, { studentId: buyer.id, productId: product.id, points: product.points })
    if (result.kind === 'created') setAttempt(result.operations[0])
    else setFailure(result.kind)
    inFlight.current = false
    setBusy(false)
  }

  return <div className="ppt-shop-purchase">
    <div role="status" ref={statusRef} tabIndex={-1}>
      {waiting ? <p>處理中，等伺服器回覆</p>
        : phase === 'committed' ? <>
          <p>已買到：{product.name}放進{buyer.name}的背包</p>
          {balance && <p>餘額 {digits(balance.before)}變成{digits(balance.after)}{baseName}</p>}
        </> : phase === 'rejected' ? <>
          <p>{rejectionMessage(attention?.code, actualProduct, product.points)}</p>
          <p>點數沒有扣</p>
        </> : phase === 'confirming' ? <>
          <p>結果確認中</p>
          {unchanged && <p>還不知道有沒有買成，點數與庫存先不動</p>}
        </> : failure ? <p>{unavailable || localFailures[failure] || '沒有買成'}</p>
          : <>
            {product.icon && <span className="ppt-shop__product-icon" aria-hidden="true">{product.icon}</span>}
            <p><strong>{buyer.name} 購買「{product.name}」</strong></p>
            {product.description && <p className="ppt-shop-purchase__description">{product.description}</p>}
            <p>花費 {digits(product.price)}{product.unit}
              {product.denomination !== 'point' && <>（{digits(product.points)}{baseName}）</>}
            </p>
            {unavailable && <p>{unavailable}</p>}
          </>}
    </div>
    <NestedActions>
      <NestedButton className="ppt-shop-purchase__dismiss" disabled={waiting} onClick={close}>
        {confirming ? '取消' : '關掉'}
      </NestedButton>
      {confirming && <NestedButton disabled={waiting || !data || Boolean(unavailable)} primary onClick={submit}>
        確認購買
      </NestedButton>}
    </NestedActions>
  </div>
}
