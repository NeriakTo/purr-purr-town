import { useId, useMemo, useState } from 'react'
import { dialogStack, openDialog } from '../app/dialog-stack.js'
import { digits } from '../passport/passbook-model.js'
import { SeatingAvatar as VillagerAvatar } from '../seating/SeatingAvatar.jsx'
import { useShopConnection, useShopData, useShopOffline } from './shop-data.js'
import { buildShop, purchaseBlock, purchaseOutcome, purchaseShortfall, shopAvailability, SHOP_NAME } from './shop-model.js'
import ShopPurchase from './ShopPurchase.jsx'
import './shop.css'

const cardReasons = {
  sold_out: '售完',
  insufficient: '餘額不足',
  price_unavailable: '目前無法確認價格或餘額',
}

function Villager({ villager, baseName, summary = false }) {
  return <>
    <VillagerAvatar value={villager.avatar} />
    <span className="ppt-shop__villager-info">
      <strong>{villager.name}</strong>
      {villager.balance !== undefined && <span>{summary && '餘額：'}{digits(villager.balance)}{baseName}</span>}
    </span>
  </>
}

function Product({ product, reason, disabled, onClick }) {
  return <button type="button" className="ppt-shop__product" disabled={disabled} onClick={onClick}>
    {product.icon && <span className="ppt-shop__product-icon" aria-hidden="true">{product.icon}</span>}
    <strong>{product.name}</strong>
    {product.description && <span className="ppt-shop__product-description">{product.description}</span>}
    {Number.isFinite(product.price) && product.unit && <b>{digits(product.price)}{product.unit}</b>}
    {Number.isInteger(product.stock) && product.stock >= 0 && <span>剩餘 {digits(product.stock)}</span>}
    {reason && <span className="ppt-shop__reason">{reason}</span>}
  </button>
}

export default function Shop({ context }) {
  const { db, scope } = context
  const data = useShopData(db, scope)
  const connected = useShopConnection(scope)
  const offline = useShopOffline()
  const [selectedId, select] = useState(null)
  const [waitingId, setWaitingId] = useState(null)
  const rosterLabel = useId()
  const model = useMemo(() => data && buildShop(data.confirmed), [data])
  if (!model) return <div className="ppt-shop ppt-shop--loading" role="status">
    {data === undefined ? '讀取中' : '商店資料無法讀取'}
  </div>

  const { students, products, baseName, meta } = model
  const buyer = students.find(student => student.id === selectedId)
  const unavailable = data.writeReason || shopAvailability(data, offline, connected)
  const pending = data.queue.filter(op => op.type === 'shop.purchase' && op.op_id !== waitingId &&
    purchaseOutcome(data, op) === 'confirming')
  const productNames = new Map(data.confirmed.filter(row => row.entity === 'product')
    .map(row => [row.key.product_id, row.value?.name]))

  function pendingLabel(op) {
    const name = productNames.get(op.payload.product_id)
    return name ? name + '：結果確認中' : '結果確認中'
  }

  function openPurchase(opener, product) {
    const panel = opener.closest('[data-ppt-dialog]')
    const parent = panel.dataset.pptDialog
    let blocked = false
    function dismiss(close) {
      if (blocked) return
      close()
      if (!opener.isConnected || opener.disabled) {
        requestAnimationFrame(() => {
          if (dialogStack.getStack().at(-1)?.id === parent && document.activeElement === panel) {
            panel.querySelector('.ppt-dialog__close')?.focus({ preventScroll: true })
          }
        })
      }
    }
    openDialog({
      title: '確認購買', variant: 'compact', parent, returnFocus: opener,
      initialFocus: '.ppt-shop-purchase__dismiss', onRequestClose: dismiss,
      content: <ShopPurchase context={context} buyer={buyer} product={product} baseName={baseName}
        close={() => dialogStack.closeTop({ viaEscape: true })} setWaitingId={setWaitingId}
        setBlocked={value => { blocked = value }} />,
    })
  }
  return <div className="ppt-shop">
    <div className="ppt-shop__villagers">
      <h3 id={rosterLabel}>選擇村民</h3>
      <div className="ppt-shop__roster" role="group" aria-labelledby={rosterLabel}>
        {students.map(villager => <button key={villager.id} type="button" aria-pressed={buyer?.id === villager.id}
          onClick={() => select(villager.id)}>
          <span className="ppt-shop__roster-entry">
            <span className="ppt-shop__roster-person"><Villager villager={villager} baseName={baseName} /></span>
            {pending.filter(op => op.payload.student_id === villager.id).map(op =>
              <span key={op.op_id} className="ppt-shop__pending">{pendingLabel(op)}</span>)}
          </span>
        </button>)}
        {!students.length && <p>沒有可購買的村民</p>}
        {pending.filter(op => !students.some(student => student.id === op.payload.student_id)).map(op => {
          const student = data.confirmed.find(row => row.entity === 'student' && row.key.student_id === op.payload.student_id)
          return <p key={op.op_id} className="ppt-shop__pending">{student?.value?.name} {pendingLabel(op)}</p>
        })}
      </div>
    </div>
    <div className="ppt-shop__goods">
      {(meta.icon || (meta.name && meta.name !== SHOP_NAME)) && <div className="ppt-shop__meta">
        {meta.icon && <span aria-hidden="true">{meta.icon}</span>}
        {meta.name && meta.name !== SHOP_NAME && <strong>{meta.name}</strong>}
      </div>}
      {buyer && <div className="ppt-shop__buyer"><Villager villager={buyer} baseName={baseName} summary /></div>}
      {unavailable && <p className="ppt-shop__notice" role="status">{unavailable}</p>}
      <div className="ppt-shop__catalog">
        {!products.length && <p className="ppt-shop__empty">商店空空如也</p>}
        {products.map(product => {
          const block = purchaseBlock(buyer, product)
          let reason = block === 'sold_out' || !unavailable ? cardReasons[block] : null
          if (!unavailable && block === 'insufficient') {
            reason += '，還差 ' + digits(purchaseShortfall(buyer, product)) + ' 積分'
          }
          return <Product key={product.id} product={product} reason={reason}
            disabled={Boolean(unavailable || block)}
            onClick={event => openPurchase(event.currentTarget, product)} />
        })}
      </div>
    </div>
  </div>
}
