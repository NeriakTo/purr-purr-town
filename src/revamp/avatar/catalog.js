import catalog from './avatar-catalog.json' with { type: 'json' }

// 頭像目錄：頭像圖庫定案的 50 種，圖檔鍵與中文名照定案名單的順序（順序不代表分配順序）。
// 名單與尺寸表放在 avatar-catalog.json，出圖程式 scripts/revamp/make-avatar-images.py 讀同一份。
// 村民的頭像欄位存字串 v2:<圖檔鍵>（例如 v2:fox）；空值或其他寫法一律當「沒有頭像」。

export const AVATAR_CATALOG = Object.freeze(catalog.avatars.map(({ key, name }) => Object.freeze({ key, name })))
export const AVATAR_KEYS = Object.freeze(AVATAR_CATALOG.map(entry => entry.key))

// 尺寸表：頭像元件只接受這裡的尺寸（見方像素）；每個尺寸另有 2 倍的圖給像素比高的螢幕。
export const AVATAR_SIZES = Object.freeze([...catalog.sizes])

const AVATAR_PREFIX = 'v2:'
const MAX_FIELD_LENGTH = 200
const NAMES = new Map(AVATAR_CATALOG.map(entry => [entry.key, entry.name]))

// 頭像欄位 → 圖檔鍵。不是 v2: 開頭、圖檔鍵不在 50 種裡、不是字串或過長，都回 null（沒有頭像）。
export function parseAvatarKey(value) {
  if (typeof value !== 'string' || value.length > MAX_FIELD_LENGTH || !value.startsWith(AVATAR_PREFIX)) return null
  const key = value.slice(AVATAR_PREFIX.length)
  return NAMES.has(key) ? key : null
}

// 圖檔鍵 → 中文名；不在名單裡回 null。
export function avatarName(key) {
  return NAMES.get(key) ?? null
}

// 尺寸不在尺寸表裡就丟錯，不默默放大縮小（要新尺寸先在名單檔加值、重跑出圖程式）。
export function assertAvatarSize(size) {
  if (!AVATAR_SIZES.includes(size)) {
    throw new TypeError(`頭像尺寸只有 ${AVATAR_SIZES.join('、')}，收到 ${String(size)}`)
  }
}
