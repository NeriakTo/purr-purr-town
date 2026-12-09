import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { taskTypeCardTones, taskTypeTone } from './task-type-tone.js'

const defaults = [
  ['作業', 'blue', '#7AB8D3'], ['訂正', 'green', '#B4DEC3'], ['攜帶物品', 'yellow', '#FFF6CC'],
  ['考試', 'purple', '#F0E9F8'], ['通知單', 'pink', '#FFADAD'], ['回條', 'teal', '#CBE6E0'],
]
const css = ['./tokens.css', './task-type-tokens.css']
  .map(path => readFileSync(new URL(path, import.meta.url), 'utf8')).join('\n')
const tokens = new Map(Array.from(css.matchAll(/(--ppt-[\w-]+):\s*([^;]+);/g), ([, name, value]) => [name, value.trim()]))

function resolve(value) {
  while (value.startsWith('var(')) value = tokens.get(value.slice(4, -1))
  expect(value).toMatch(/^#[0-9A-F]{6}$/i)
  return value
}

const channels = hex => hex.slice(1).match(/../g).map(value => parseInt(value, 16) / 255)
const weighted = ([red, green, blue]) => 0.2126 * red + 0.7152 * green + 0.0722 * blue
const luminance = hex => weighted(channels(hex).map(value =>
  value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4))

test('六個預設類型分別使用指定色票', () => {
  for (const [name, tone, hex] of defaults) {
    const color = taskTypeTone(name)
    expect(color).toBe(`var(--ppt-task-type-${tone})`)
    expect(resolve(color)).toBe(hex)
  }
})

test('自訂名稱順序變動仍對到同一色且只使用剩餘色票', () => {
  const names = ['測試01', '測試02', '測試03', 'constructor', '__proto__', '測試04']
  const expected = new Map(names.map(name => [name, taskTypeTone(name)]))
  expect(new Set(expected.values())).toEqual(new Set(['var(--ppt-task-type-orange)', 'var(--ppt-task-type-slate)']))
  for (const name of [...names].reverse()) expect(taskTypeTone(name)).toBe(expected.get(name))
})

test('全色盤的文字對比達 4.5 且灰階至少相差 8 階', () => {
  const colors = [...defaults.map(([, tone]) => tone), 'orange', 'slate']
    .map(tone => resolve(`var(--ppt-task-type-${tone})`))
  const ink = luminance(resolve('var(--ppt-task-type-ink)'))
  for (const color of colors) {
    const face = luminance(color)
    expect((Math.max(face, ink) + 0.05) / (Math.min(face, ink) + 0.05)).toBeGreaterThanOrEqual(4.5)
  }
  const grays = colors.map(color => Math.round(255 * weighted(channels(color)))).sort((a, b) => a - b)
  for (let index = 1; index < grays.length; index++) expect(grays[index] - grays[index - 1]).toBeGreaterThanOrEqual(8)
})

test('自訂類型的今日任務卡依名稱分到兩種淡底，不落回灰底', () => {
  const names = ['測試01', '測試02', '測試03', 'constructor', '__proto__', '測試04']
  const tones = names.map(name => taskTypeCardTones(name))
  for (const tone of tones) expect(tone).toBeDefined()
  expect(new Set(tones.map(tone => tone['--task-type-soft-tone']))).toEqual(new Set([
    'var(--ppt-look-orange-tint)', 'var(--ppt-look-olive-tint)',
  ]))
})
