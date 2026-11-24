import { readFile, stat } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { FUNCTIONS } from '../app/functions.js'
import { DEMO_ROWS } from '../testing/demo/demo-class.js'

// 第 4 版外觀的樣式變數：名稱與值照設計稿第 4 版，切面圖由變數以相對路徑引用。只讀檔案字串。
// 讀檔與對比的算法照 tokens.test.js。
const tokensUrl = new URL('./tokens.css', import.meta.url)
const source = await readFile(tokensUrl, 'utf8')

function readVariables(css) {
  const variables = new Map()
  for (const match of css.matchAll(/(--ppt-[\w-]+)\s*:\s*([^;]+);/g)) variables.set(match[1], match[2].trim())
  return variables
}

const variables = readVariables(source)

function resolveValue(name, seen = new Set()) {
  if (seen.has(name)) throw new Error(`變數循環引用：${name}`)
  seen.add(name)
  const value = variables.get(name)
  if (value === undefined) throw new Error(`缺少變數 ${name}`)
  const reference = value.match(/^var\((--ppt-[\w-]+)\)$/)
  return reference ? resolveValue(reference[1], seen) : value
}

// WCAG 2 的相對亮度與對比值。
function luminance(hex) {
  const value = hex.replace('#', '')
  const full = value.length === 3 ? [...value].map(digit => digit + digit).join('') : value
  const [r, g, b] = [0, 2, 4].map(start => parseInt(full.slice(start, start + 2), 16) / 255)
    .map(channel => channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(left, right) {
  const [high, low] = [luminance(left), luminance(right)].sort((a, b) => b - a)
  return (high + 0.05) / (low + 0.05)
}

// 名稱與寫在 tokens.css 的值（已凍結的名稱表）。
const EXPECTED = Object.freeze({
  '--ppt-v4-band': '#2F3E66',
  '--ppt-v4-band-image': 'url("./v4/band.svg")',
  '--ppt-v4-band-shadow': '0 4px 0 #22304F',
  '--ppt-v4-raised-shadow': '0 3px 0 rgba(10, 26, 48, .55)',
  '--ppt-v4-on-band-line': '#FFFFFF',
  '--ppt-v4-ice': '#EDF6FA',
  '--ppt-v4-page-image': 'url("./v4/page.svg")',
  '--ppt-v4-page-image-size': '360px 240px',
  '--ppt-v4-col-strip-image': 'url("./v4/col-strip.svg")',
  '--ppt-v4-col-strip-size': '240px 6px',
  '--ppt-v4-line': '#C3DCEA',
  '--ppt-v4-hard': '#C3DCEA',
  '--ppt-v4-hard-btn': '#B9C8D2',
  '--ppt-v4-press': '#165278',
  '--ppt-v4-sand': '#FBE6CB',
  '--ppt-v4-sand-line': '#E8CFA6',
  '--ppt-v4-tint': '#F0F7FB',
  '--ppt-v4-divider': '#DDEAF1',
  '--ppt-v4-unassigned-line': '#A9C3D2',
  '--ppt-v4-sh-col': '0 4px 0 var(--ppt-v4-hard)',
  '--ppt-v4-sh-card': '0 2px 0 var(--ppt-v4-hard)',
  '--ppt-v4-sh-btn': '0 2px 0 var(--ppt-v4-hard-btn)',
  '--ppt-v4-r-card': '8px',
  '--ppt-v4-r-col': '12px',
  '--ppt-roof-tasks': '#A8714A',
  '--ppt-roof-history': '#5E9F9C',
  '--ppt-roof-shop': '#E8904A',
  '--ppt-roof-wealth': '#6E90B3',
  '--ppt-roof-tools': '#9A5E46',
  '--ppt-roof-seating': '#E3907E',
  '--ppt-roof-squads': 'var(--ppt-wood)',
  '--ppt-roof-comments': '#C2768A',
  '--ppt-roof-settings': '#8FA4B5',
  '--ppt-flag-a': '#4C93C6',
  '--ppt-flag-b': '#E3897A',
  '--ppt-flag-c': '#3F9C96',
  '--ppt-flag-d': '#E89A4C',
  '--ppt-flag-e': '#C7799A',
  '--ppt-flag-f': '#7D8CC4',
  '--ppt-flag-none': 'var(--ppt-btn-line)',
  '--ppt-focus-band-outer': '#FFFFFF',
  '--ppt-focus-band-inner': 'var(--ppt-v4-band)',
})

// 頁首切面圖裡最淺、最深的一格（五版說明第六節新色值表；頂列對照說明 6.2）。
const BAND_LIGHTEST = '#3F98D1'
const BAND_DARKEST = '#23385A'

const IMAGE_VARIABLES = ['--ppt-v4-band-image', '--ppt-v4-page-image', '--ppt-v4-col-strip-image']

describe('第 4 版樣式變數', () => {
  it('名稱表裡每個變數都有，值和名稱表相同', () => {
    const actual = Object.fromEntries(Object.keys(EXPECTED).map(name => [name, variables.get(name)]))
    expect(actual).toEqual(EXPECTED)
  })

  it('引用既有變數的三個值，算出來和設計稿相同（小隊管理木色、無小隊窄條、切面焦點框內圈）', () => {
    expect(resolveValue('--ppt-roof-squads')).toBe('#C99A6B')
    expect(resolveValue('--ppt-flag-none')).toBe('#9AA6AF')
    expect(resolveValue('--ppt-focus-band-inner')).toBe('#2F3E66')
  })

  it('屋頂色照九個功能代號命名，小隊旗色照假資料的小隊代號命名', () => {
    const dialogCodes = FUNCTIONS.filter(item => item.kind === 'dialog').map(item => item.code)
    expect(dialogCodes).toHaveLength(9)
    for (const code of dialogCodes) expect(variables.has(`--ppt-roof-${code}`), code).toBe(true)
    const groupKeys = DEMO_ROWS.filter(row => row.entity === 'group').map(row => row.key.group_key)
    expect(groupKeys).toHaveLength(6)
    for (const key of groupKeys) expect(variables.has(`--ppt-flag-${key.toLowerCase()}`), key).toBe(true)
  })
})

describe('第 4 版的對比', () => {
  it('深色切面上的焦點框外圈：對切面最淺、最深一格都不低於 3，對內圈也不低於 3', () => {
    const outer = resolveValue('--ppt-focus-band-outer')
    expect(contrast(outer, BAND_LIGHTEST)).toBeGreaterThanOrEqual(3)
    expect(contrast(outer, BAND_DARKEST)).toBeGreaterThanOrEqual(3)
    expect(contrast(outer, resolveValue('--ppt-focus-band-inner'))).toBeGreaterThanOrEqual(3)
  })

  it('切面上的白卡對最淺一格不低於 3', () => {
    expect(contrast(resolveValue('--ppt-card'), BAND_LIGHTEST)).toBeGreaterThanOrEqual(3)
  })

  it('主文字對小隊標題列淺冰藍、對布告欄沙色都不低於 4.5', () => {
    const text = resolveValue('--ppt-text')
    expect(contrast(text, resolveValue('--ppt-v4-tint'))).toBeGreaterThanOrEqual(4.5)
    expect(contrast(text, resolveValue('--ppt-v4-sand'))).toBeGreaterThanOrEqual(4.5)
  })
})

describe('第 4 版的切面圖', () => {
  it('三個圖的變數都用相對路徑引用，指到存在的檔', async () => {
    const paths = IMAGE_VARIABLES.map(name => {
      const match = resolveValue(name).match(/^url\("(\.\/v4\/[a-z0-9-]+\.svg)"\)$/)
      expect(match, name).not.toBeNull()
      return match[1]
    })
    expect(new Set(paths).size).toBe(3)
    for (const path of paths) {
      const file = await stat(new URL(path, tokensUrl))
      expect(file.isFile(), path).toBe(true)
      expect(file.size, path).toBeGreaterThan(0)
    }
  })
})
