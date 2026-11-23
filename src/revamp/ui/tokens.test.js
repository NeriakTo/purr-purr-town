import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'

// 全站樣式變數：色值照設計稿，焦點框在三種底上都看得清楚。只讀檔案字串。
const source = await readFile(new URL('./tokens.css', import.meta.url), 'utf8')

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

describe('全站樣式變數', () => {
  it('主要按鈕、按下、主文字、次要文字照設計稿', () => {
    expect(resolveValue('--ppt-ocean').toUpperCase()).toBe('#1F6F9F')
    expect(resolveValue('--ppt-ocean-press').toUpperCase()).toBe('#17567D')
    expect(resolveValue('--ppt-text').toUpperCase()).toBe('#3F4A52')
    expect(resolveValue('--ppt-text-2').toUpperCase()).toBe('#6B7278')
  })

  it('圓角四級、陰影三級、字型清單用系統字型', () => {
    expect(['--ppt-r-1', '--ppt-r-2', '--ppt-r-3', '--ppt-r-4'].map(name => resolveValue(name)))
      .toEqual(['6px', '10px', '14px', '20px'])
    for (const name of ['--ppt-sh-1', '--ppt-sh-2', '--ppt-sh-3']) expect(resolveValue(name)).toMatch(/px/)
    expect(resolveValue('--ppt-font')).toBe('"Noto Sans TC", "PingFang TC", "Heiti TC", "Microsoft JhengHei", system-ui, sans-serif')
  })

  it('焦點框：外圈對淺海底與白卡片、內圈對海洋藍按鈕，對比都不低於 3', () => {
    const outer = resolveValue('--ppt-focus-outer')
    const inner = resolveValue('--ppt-focus-inner')
    const sea = resolveValue('--ppt-sea')
    const card = resolveValue('--ppt-card')
    const ocean = resolveValue('--ppt-ocean')
    expect(contrast(outer, sea)).toBeGreaterThanOrEqual(3)
    expect(contrast(outer, card)).toBeGreaterThanOrEqual(3)
    expect(contrast(inner, ocean)).toBeGreaterThanOrEqual(3)
    expect(contrast(outer, inner)).toBeGreaterThanOrEqual(3)
  })

  it('全站焦點框套在 :focus-visible 上，外圈用描邊、內圈用陰影', () => {
    const rule = source.match(/:focus-visible\s*\{([^}]*)\}/)
    expect(rule).not.toBeNull()
    expect(rule[1]).toMatch(/outline:\s*var\(--ppt-focus-width\)\s+solid\s+var\(--ppt-focus-outer\)/)
    expect(rule[1]).toMatch(/box-shadow:[^;]*var\(--ppt-focus-inner\)/)
  })

  it('使用者開了減少動態時，動畫與轉場全部停用', () => {
    const block = source.match(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{([\s\S]*?)\n\}/)
    expect(block).not.toBeNull()
    expect(block[1]).toMatch(/animation:\s*none\s*!important/)
    expect(block[1]).toMatch(/transition:\s*none\s*!important/)
  })
})
