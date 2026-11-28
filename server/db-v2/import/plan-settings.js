import { validCutoverDate } from '../../migration/decisions.js'

const defaultSettings = {
  currency: {
    base: { name: '積分', icon: '💎' },
    tier1: { name: '小魚乾', rate: 100, icon: '🐟' },
    tier2: { name: '貓餅乾', rate: 1000, icon: '🍪' },
  },
  ruleCategories: [
    { id: 'cat_homework', name: '作業', icon: '📚' },
    { id: 'cat_discipline', name: '秩序', icon: '📏' },
    { id: 'cat_class', name: '課堂表現', icon: '🎯' },
    { id: 'cat_hygiene', name: '整潔', icon: '🧹' },
  ],
  shopMeta: { name: '橘喵商店', icon: '🐱' },
  taskTypes: ['作業', '訂正', '攜帶物品', '考試', '通知單', '回條'],
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function validRate(value) {
  return Number.isInteger(value) && value >= 1 && value <= 100000
}

function legacyRate(raw, key, fallback) {
  if (!Object.hasOwn(raw, key)) return fallback
  const value = raw[key]
  return typeof value === 'string' || typeof value === 'number' ? Number.parseInt(value, 10) : NaN
}

function currencyFromRates(raw) {
  if (!isObject(raw)) return null
  const { base, tier1, tier2 } = defaultSettings.currency
  return {
    base: { ...base },
    tier1: { ...tier1, rate: legacyRate(raw, 'fish', tier1.rate) },
    tier2: { ...tier2, rate: legacyRate(raw, 'cookie', tier2.rate) },
  }
}

function validCurrency(value) {
  return isObject(value) && isObject(value.base) && isObject(value.tier1) && isObject(value.tier2) &&
    validRate(value.tier1.rate) && validRate(value.tier2.rate)
}

function validTaskTypes(value) {
  return Array.isArray(value) && value.every(item => typeof item === 'string' && item !== '') &&
    new Set(value).size === value.length
}

function validPeriods(value) {
  return isObject(value) && Object.values(value).every(period =>
    isObject(period) && ['start', 'end'].every(key =>
      !Object.hasOwn(period, key) || period[key] === null ||
      (validCutoverDate(period[key]) && !period[key].startsWith('0000-')),
    ),
  )
}

export function mapSettings(classRow, settings, errors) {
  const entries = []
  function add(key, value) {
    entries.push({ class_id: classRow.id, key, value, rev: 1, last_op_id: null })
  }
  function addSource(key, source, value, valid) {
    if (valid) add(key, value)
    else errors.push({ code: 'INVALID_IMPORTED_SETTING', path: source.source_path, value: source.raw })
  }

  const currency = settings.get('currency') ?? settings.get('currencyRates')
  if (currency) {
    const value = currency.key === 'currency' ? currency.raw : currencyFromRates(currency.raw)
    addSource('currency', currency, value, validCurrency(value))
  } else add('currency', structuredClone(defaultSettings.currency))

  const categories = settings.get('ruleCategories')
  if (categories) addSource('ruleCategories', categories, categories.raw, Array.isArray(categories.raw) && categories.raw.every(isObject))
  else add('ruleCategories', structuredClone(defaultSettings.ruleCategories))

  const taskTypes = settings.get('taskTypes')
  if (taskTypes) addSource('taskTypes', taskTypes, taskTypes.raw, validTaskTypes(taskTypes.raw))
  else add('taskTypes', [...defaultSettings.taskTypes])

  const shop = settings.get('shop')
  if (!shop) add('shopMeta', { ...defaultSettings.shopMeta })
  else if (!isObject(shop.raw)) addSource('shopMeta', shop, null, false)
  else {
    const value = Object.fromEntries(Object.entries(shop.raw).filter(([key]) => key === 'name' || key === 'icon'))
    addSource('shopMeta', shop, value, Object.values(value).every(field => typeof field === 'string'))
  }

  const periods = settings.get('semesterPeriods')
  if (periods) addSource('semesterPeriods', periods, periods.raw, validPeriods(periods.raw))

  const semester = classRow.current_semester
  if (typeof semester === 'string' && /^[0-9]{2,3}-[12]$/.test(semester)) {
    add('currentSemester', semester)
  } else {
    errors.push({ code: 'INVALID_IMPORTED_SEMESTER', path: '/data/settings/currentSemester', value: semester })
  }
  return entries
}
