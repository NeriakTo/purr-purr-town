import { useRef, useState } from 'react'
import { closeDialog, openDialog } from '../app/dialog-stack.js'
import { useClassWritePolicy } from '../app/use-class-write-policy.js'
import { NestedActions, NestedButton } from '../nested/NestedActions.jsx'
import { openNestedDialog } from '../nested/nested-dialog.js'
import { requireText } from '../ops/validation.js'
import { SettingIconPicker } from './SettingIconPicker.jsx'
import { SettingsHistoryOriginal } from './settings-history-destination.jsx'
import { useSettingsHistoryDestination } from './settings-history-destination.js'

export function SettingsIcon({ icon, disabled, onSelect, historyField }) {
  return <div className="ppt-settings__icon">
    <span>圖示</span>
    <button type="button" className="ppt-button" aria-label="換圖示" disabled={disabled} data-history-field={historyField}
      onClick={event => {
        const id = openDialog({
          title: '選擇圖示', size: 'S', returnFocus: event.currentTarget,
          content: <SettingIconPicker value={icon} onSelect={onSelect} close={() => closeDialog(id)} />,
        })
      }}>{icon || '換圖示'}</button>
  </div>
}

function DeleteCategory({ close, remove }) {
  const reason = useClassWritePolicy()?.reason
  return <>
    {reason && <p role="status">{reason}</p>}
    <NestedActions>
      <NestedButton onClick={close}>取消</NestedButton>
      <NestedButton primary disabled={Boolean(reason)} onClick={remove}>刪除</NestedButton>
    </NestedActions>
  </>
}

function CategoryEditor({ categories, index, onChange, close, afterDelete }) {
  const category = categories[index]
  const reason = useClassWritePolicy()?.reason
  const [name, setName] = useState(category?.name ?? '')
  const [icon, setIcon] = useState(category?.icon)
  const [problem, setProblem] = useState('')
  function save() {
    if (reason) return
    const nextName = name.trim()
    try {
      requireText(nextName, 'name', 1, Infinity)
    } catch {
      return setProblem('請輸入名稱')
    }
    if (nextName === '未分類' || categories.some((item, i) => i !== index && item.name === nextName && nextName !== category?.name)) {
      return setProblem('類別名稱已使用')
    }
    const next = { ...category, id: category?.id ?? crypto.randomUUID(), name: nextName, ...(icon != null && { icon }) }
    onChange(category ? categories.map((item, i) => i === index ? next : item) : [...categories, next])
    close()
  }
  function remove(returnFocus) {
    openNestedDialog({
      title: '刪除類別', returnFocus,
      content: ({ close: closeConfirm }) => <DeleteCategory close={closeConfirm} remove={() => {
        onChange(categories.filter((_, i) => i !== index))
        closeConfirm()
        close()
        requestAnimationFrame(afterDelete)
      }} />,
    })
  }
  return <div className="ppt-settings-child">
    <div className="ppt-settings__fields">
      <label>類別名稱<input value={name} disabled={Boolean(reason)} onChange={event => { setName(event.target.value); setProblem('') }}
        onKeyDown={event => { if (event.key === 'Enter') save() }} /></label>
      <SettingsIcon icon={icon} disabled={Boolean(reason)} onSelect={setIcon} />
    </div>
    {reason && <p role="status">{reason}</p>}
    {problem && <p role="alert">{problem}</p>}
    <NestedActions>
      {category && <NestedButton disabled={Boolean(reason)} onClick={event => remove(event.currentTarget)}>刪除類別</NestedButton>}
      <NestedButton onClick={close}>取消</NestedButton>
      <NestedButton primary disabled={Boolean(reason)} onClick={save}>確定</NestedButton>
    </NestedActions>
  </div>
}

function RuleRow({ rule, categories, disabled, affected, stale, setRule, focusRule, polarity, destination }) {
  const locked = disabled || rule.incomplete
  const invalid = affected.has('rule:' + rule.id)
  const originalCategory = categories.includes(rule.category) ? rule.category : ''
  const update = patch => setRule(rule.id, patch)
  const destinationProps = useSettingsHistoryDestination(destination)
  const field = name => destination ? name : undefined
  return <div className="ppt-settings__rule" data-rule-id={rule.id} data-affected={invalid || undefined} {...destinationProps}>
    <div className="ppt-settings__fields">
      <label>規則名稱<input value={rule.name} disabled={locked || rule.disabled} aria-invalid={invalid || undefined}
        data-history-field={field('name')}
        onChange={event => update({ name: event.target.value })} /></label>
      <label>金額<input type="number" min={polarity === 1 ? 0 : -100000} max={polarity === 1 ? 100000 : 0}
        value={rule.amount} disabled={locked || rule.disabled} aria-invalid={invalid || undefined} data-history-field={field('amount')}
        onChange={event => update({ amount: event.target.value, polarity })} /></label>
      <label>分類<select value={originalCategory} disabled={locked || rule.disabled} data-history-field={field('category')}
        onChange={event => {
          update({ category: event.target.value })
          focusRule(rule.id, 'select')
        }}>
        <option value="">未分類</option>
        {categories.map(name => <option key={name}>{name}</option>)}
      </select></label>
    </div>
    <button type="button" className="ppt-button" disabled={locked} data-history-field={field('disabled')}
      onClick={() => update({ disabled: !rule.disabled, ...(rule.disabled && !originalCategory && { category: '' }) })}>
      {rule.disabled ? '重新啟用' : '停用'}
    </button>
    {stale?.has('rule:' + rule.id) && <p role="alert">
      這一條剛被另一台裝置改成{rule.amount < 0 ? '扣' : '加'} {Math.abs(rule.amount)}，你的修改沒有存
    </p>}
    <SettingsHistoryOriginal destination={destination} row />
  </div>
}

export function BehaviorSettings({ categories, rules, disabled, categoriesLocked, affected, stale, setCategories, setRule, destination }) {
  const [showDisabled, setShowDisabled] = useState(() => rules.some(rule => rule.id === destination?.id && rule.disabled))
  const categoriesDestination = destination?.key === 'ruleCategories' ? destination : undefined
  const destinationProps = useSettingsHistoryDestination(categoriesDestination)
  const addCategory = useRef(null)
  const chips = useRef(null)
  const page = useRef(null)
  const names = [...new Set(categories.map(({ name }) => name).filter(name => name && name !== '未分類'))]
  const hasOrphans = rules.some(rule => !names.includes(rule.category))
  const groups = [...names, ...(!names.length || hasOrphans ? [''] : [])]
  const visible = rules.filter(rule => !rule.disabled || showDisabled)
  function edit(index, returnFocus) {
    const id = openDialog({
      title: categories[index] ? '編輯類別' : '＋ 新增類別', size: 'S', returnFocus,
      content: <CategoryEditor categories={categories} index={index} onChange={setCategories}
        close={() => closeDialog(id)}
        afterDelete={() => (chips.current?.querySelectorAll('button')[index] ??
          chips.current?.querySelector('button:last-child') ?? addCategory.current)?.focus()} />,
    })
  }
  function focusRule(id, control) {
    requestAnimationFrame(() => page.current?.querySelector(`[data-rule-id="${CSS.escape(id)}"] ${control}`)?.focus())
  }
  function add(category, polarity) {
    const id = crypto.randomUUID()
    setRule(id, { name: '', icon: null, amount: '', kind: 'manual', category, disabled: false, polarity })
    focusRule(id, 'input')
  }
  return <div className="ppt-settings__v26" ref={page}>
    <section className="ppt-settings__section" data-affected={affected.has('ruleCategories') || undefined} {...destinationProps}>
      <div className="ppt-settings__bar">
        <h3>類別管理</h3>
        <button type="button" className="ppt-button" ref={addCategory} disabled={disabled || categoriesLocked}
          data-history-field={categoriesDestination ? 'addCategory' : undefined}
          onClick={event => edit(categories.length, event.currentTarget)}>＋ 新增類別</button>
      </div>
      <SettingsHistoryOriginal destination={categoriesDestination} />
      <div className="ppt-settings__actions" ref={chips}>
        {categories.map(({ name, icon }, index) => <button type="button" className="ppt-button"
          key={index} disabled={disabled || categoriesLocked}
          onClick={event => edit(index, event.currentTarget)} aria-label={name || '未分類'}>
          {icon} {name || '未分類'}
        </button>)}
      </div>
      {!categories.length && <p>尚無類別</p>}
      {rules.some(rule => rule.disabled) && <label className="ppt-settings__check">
        <input type="checkbox" checked={showDisabled} onChange={event => setShowDisabled(event.target.checked)} />顯示已停用
      </label>}
    </section>
    {!visible.length && <p>尚無規則</p>}
    {groups.map(name => <section className="ppt-settings__section" key={name}>
      <h3>{name || '未分類'}</h3>
      <div className="ppt-settings__rule-groups">
        {[1, -1].map(polarity => <div key={polarity}>
          <h4>{polarity === 1 ? '加分項目' : '扣分項目'}</h4>
          {visible.filter(rule => (names.includes(rule.category) ? rule.category : '') === name &&
            (rule.polarity ?? (Number(rule.amount) < 0 ? -1 : 1)) === polarity)
            .map(rule => <RuleRow key={rule.id} rule={rule} categories={names} disabled={disabled} stale={stale}
              affected={affected} setRule={setRule} focusRule={focusRule} polarity={polarity}
              destination={destination?.id === rule.id ? destination : undefined} />)}
          <button type="button" className="ppt-button" disabled={disabled} onClick={() => add(name, polarity)}>
            {polarity === 1 ? '＋ 新增加分' : '＋ 新增扣分'}
          </button>
        </div>)}
      </div>
    </section>)}
  </div>
}
