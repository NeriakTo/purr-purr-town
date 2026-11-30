import { useLayoutEffect, useRef, useState } from 'react'
import { NestedActions, NestedButton } from '../nested/NestedActions.jsx'
import { digits } from '../passport/passbook-model.js'
import { usePassportOffline, usePassportSettlements } from '../passport/passport-data.js'
import { submitPurchase, useShopConnection, useShopData } from './shop-data.js'
import { confirmedPurchaseBalance, purchaseOutcome, shopAvailability } from './shop-model.js'

export default function ShopPurchase({ context, buyer, product, baseName, close, setBlocked }) {
  const { db, scope } = context
  const data = useShopData(db, scope)
  const offline = usePassportOffline()
  const connected = useShopConnection()
  const events = usePassportSettlements(scope)
  const [attempt, setAttempt] = useState(null)
  const [failure, setFailure] = useState(null)
  const [busy, setBusy] = useState(false)
  const inFlight = useRef(false)
  const statusRef = useRef(null)
  const unavailable = shopAvailability(data, offline, connected)
  const phase = purchaseOutcome(data, attempt, events[attempt?.op_id], true)
  const waiting = busy || phase === 'processing'
  const confirming = !attempt && !failure
  const balance = phase === 'committed' ? confirmedPurchaseBalance(data, attempt) : null

  useLayoutEffect(() => {
    setBlocked(waiting)
    if (waiting && !statusRef.current.closest('[inert]')) statusRef.current.focus({ preventScroll: true })
  }, [setBlocked, waiting])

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
        </> : failure ? <p>沒有買成</p>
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
