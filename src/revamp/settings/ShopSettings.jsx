import { useLayoutEffect, useRef } from 'react'
import { PRODUCT_UNITS } from '../ops/product-settings.definitions.js'
import { SettingsIcon } from './BehaviorSettings.jsx'
import { SettingsHistoryOriginal } from './settings-history-destination.jsx'
import { useSettingsHistoryDestination } from './settings-history-destination.js'

const boundedStock = value => Number.isInteger(value) && value >= 0 && value <= 100000

function ProductRow({ product, currency, disabled, affected, stockPending, setProduct, destination, originalText }) {
  const row = useRef(null)
  const name = useRef(null)
  const enable = useRef(null)
  useLayoutEffect(() => {
    if (!destination) return
    const control = product.disabled ? enable.current : name.current
    const target = control?.disabled ? row.current : control
    row.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    target?.focus({ preventScroll: true })
  }, [destination, product.disabled])
  const locked = disabled || product.incomplete
  const editable = !locked && !product.disabled
  const invalid = affected.has('product:' + product.id) || undefined
  const set = patch => setProduct(product.id, patch)
  const field = (key, label, numeric = false) => <label>{label}
    {key === 'stock' && product.stock == null && <span aria-hidden="true">—</span>}
    <input ref={key === 'name' ? name : undefined} aria-label={label} aria-invalid={invalid}
      type={numeric ? 'number' : 'text'} value={product[key] ?? ''}
      disabled={!editable || (key === 'stock' && stockPending)}
      onChange={event => set({ [key]: event.target.value })} />
  </label>
  const tiers = { point: currency.base, fish: currency.tier1, cookie: currency.tier2 }
  return <div ref={row} className="ppt-settings__product" data-affected={invalid} data-product-id={product.id}
    data-product-destination={destination || undefined} tabIndex={destination ? -1 : undefined}>
    <SettingsIcon icon={product.icon} disabled={!editable} onSelect={icon => set({ icon })} />
    {field('name', '商品名稱')}
    {field('stock', '庫存', true)}
    {field('price', '價格', true)}
    <label>幣別<select value={product.price_unit ?? ''} disabled={!editable} onChange={event => set({ price_unit: event.target.value })}>
      {!PRODUCT_UNITS.includes(product.price_unit) && <option value={product.price_unit ?? ''}>—</option>}
      {PRODUCT_UNITS.map(unit => <option key={unit} value={unit}>{tiers[unit].icon} {tiers[unit].name}</option>)}
    </select></label>
    {field('description', '描述（選填）')}
    <button ref={enable} type="button" className="ppt-button" disabled={locked || (product.disabled && stockPending)}
      onClick={() => set({ disabled: !product.disabled })}>{product.disabled ? '重新啟用' : '停用'}</button>
    {product.needsInitial && field('initial_stock', '初始庫存', true)}
    {stockPending && <p className="ppt-settings__row-message" role="alert">庫存有待送的異動，請等資料更新再儲存</p>}
    {destination && originalText && <p className="ppt-settings__product-original">{originalText}</p>}
  </div>
}

export function ShopSettings({ meta, products, currency, disabled, metaLocked, affected, pendingStock, setMeta, setProduct,
  productId, originalText, destination }) {
  const destinationProps = useSettingsHistoryDestination(destination)
  return <div className="ppt-settings__v26">
    <section className="ppt-settings__section" data-affected={affected.has('shopMeta') || undefined} {...destinationProps}>
      <h3>商店資訊</h3>
      <SettingsHistoryOriginal destination={destination} />
      <div className="ppt-settings__fields">
        <label>商店名稱<input value={meta.name ?? ''} disabled={disabled || metaLocked}
          data-history-field={destination ? 'name' : undefined}
          onChange={event => setMeta({ ...meta, name: event.target.value })} /></label>
        <SettingsIcon icon={meta.icon} disabled={disabled || metaLocked} historyField={destination ? 'icon' : undefined}
          onSelect={icon => setMeta({ ...meta, icon })} />
      </div>
    </section>
    <section className="ppt-settings__section">
      <h3>商品列表</h3>
      {!products.length && <p>尚無商品</p>}
      {products.map(product => <ProductRow key={product.id}
        product={{ ...product, needsInitial: product.existing && !boundedStock(product.originalInitialStock) }}
        currency={currency} disabled={disabled} affected={affected} destination={product.id === productId} originalText={originalText}
        stockPending={pendingStock.has(product.id)} setProduct={setProduct} />)}
      <button type="button" className="ppt-button" disabled={disabled} onClick={() =>
        setProduct(crypto.randomUUID(), { name: '', stock: '', price: '', price_unit: 'point', description: null, icon: null, disabled: false })
      }>＋ 新增商品</button>
    </section>
  </div>
}
