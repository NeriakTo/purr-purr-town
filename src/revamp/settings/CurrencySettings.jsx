import { SettingsIcon } from './BehaviorSettings.jsx'
import { SettingsHistoryOriginal } from './settings-history-destination.jsx'
import { useSettingsHistoryDestination } from './settings-history-destination.js'

const tiers = { base: '基礎單位', tier1: '第一層貨幣', tier2: '第二層貨幣' }
const validRate = rate => Number.isInteger(rate) && rate >= 1 && rate <= 100000

function preview(amount, levels) {
  const pieces = []
  for (const { name, rate } of levels) {
    const count = Math.floor(amount / rate)
    if (count) pieces.push(count + ' ' + name)
    amount %= rate
  }
  return pieces.join(' ') || '0 ' + levels.at(-1).name
}

export function CurrencySettings({ currency, disabled, locked, affected, setCurrency, destination }) {
  const { base, tier1, tier2 } = currency
  const fish = { ...tier1, rate: Number(tier1.rate) }
  const cookie = { ...tier2, rate: Number(tier2.rate) }
  const point = { ...base, rate: 1 }
  const ratesValid = validRate(fish.rate) && validRate(cookie.rate)
  const destinationProps = useSettingsHistoryDestination(destination)
  return <div className="ppt-settings__v26">
    {Object.entries(tiers).map(([key, label]) => {
      const tier = currency[key]
      const update = patch => setCurrency({ ...currency, [key]: { ...tier, ...patch } })
      const target = destination?.field?.startsWith(key + '.')
      const field = name => target ? key + '.' + name : undefined
      return <section key={key} className="ppt-settings__section" data-affected={affected.has('currency') || undefined}
        {...(target && destinationProps)}>
        <h3>{label}</h3>
        {target && <SettingsHistoryOriginal destination={destination} />}
        <div className="ppt-settings__fields">
          <label>名稱<input value={tier.name ?? ''} disabled={disabled || locked} data-history-field={field('name')}
            onChange={event => update({ name: event.target.value })} /></label>
          {key !== 'base' && <label>1 個等於幾積分<input type="number" value={tier.rate ?? ''} disabled={disabled || locked}
            data-history-field={field('rate')}
            onChange={event => update({ rate: event.target.value })} /></label>}
          <SettingsIcon icon={tier.icon} disabled={disabled || locked} historyField={field('icon')}
            onSelect={icon => update({ icon })} />
        </div>
      </section>
    })}
    <section className="ppt-settings__section">
      <h3>換算預覽</h3>
      {ratesValid && <>
        <p>範例：1,280 {point.name} ＝ {preview(1280, [cookie, fish, point])}</p>
        <p>1 {cookie.name} ＝ {preview(cookie.rate, [fish, point])}</p>
      </>}
    </section>
  </div>
}
