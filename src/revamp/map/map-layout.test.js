import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { FUNCTIONS } from '../app/functions.js'
import {
  BUILDING_POSITIONS, BUILDING_TIERS, buildingTier, MAP_FUNCTIONS, PLAZA_POSITION, PLAZA_SIZE, positionStyle,
} from './map-layout.js'

// 地圖頁定案稿的位置表（照順序：任務總覽、村莊歷史、橘喵商店、財富榜、課堂法寶、座位表、小隊管理、評語助手、村莊設定）。
const DESIGN_POS = [[12, 16], [33, 11], [54, 14], [73, 22], [15, 42], [72, 48], [18, 68], [40, 72], [62, 70]]

describe('地圖頁的入口與位置', () => {
  it('九個入口就是功能代號表裡開視窗的九個，順序與名稱相同', () => {
    expect(MAP_FUNCTIONS.map(item => item.name)).toEqual(
      ['任務總覽', '村莊歷史', '橘喵商店', '財富榜', '課堂法寶', '座位表', '小隊管理', '評語助手', '村莊設定'])
    expect(MAP_FUNCTIONS.every(item => FUNCTIONS.includes(item))).toBe(true)
  })

  it('九棟按鈕的位置照定案稿的位置表，廣場在 42%、40%、132×84', () => {
    expect(MAP_FUNCTIONS.map(item => BUILDING_POSITIONS[item.code])).toEqual(DESIGN_POS)
    expect(Object.keys(BUILDING_POSITIONS)).toHaveLength(9)
    expect(PLAZA_POSITION).toEqual([42, 40])
    expect(PLAZA_SIZE).toEqual([132, 84])
    expect(positionStyle([12, 16])).toEqual({ left: '12%', top: '16%' })
  })

  it('按鈕三級尺寸：1180 以下 118×76，1180 以上 118×100，1440 以上 118×124；加高的三分之二往上', () => {
    expect([1023, 1024, 1179].map(width => buildingTier(width))).toEqual(Array(3).fill(BUILDING_TIERS[0]))
    expect(buildingTier(1180)).toMatchObject({ width: 118, height: 100, raise: 16 })
    expect(buildingTier(1439)).toMatchObject({ width: 118, height: 100, raise: 16 })
    expect(buildingTier(1440)).toMatchObject({ width: 118, height: 124, raise: 32 })
    expect(buildingTier(2000)).toMatchObject({ height: 124 })
    for (const tier of BUILDING_TIERS) expect(tier.raise).toBe(((tier.height - 76) * 2) / 3)
  })
})

describe('地圖頁樣式的規則', () => {
  const files = ['band.css', 'map-topbar.css', 'map-page.css']
  const read = file => readFile(new URL(file, import.meta.url), 'utf8')

  it('不新增樣式變數：只用 tokens.css 的變數，不宣告自己的', async () => {
    for (const file of files) expect(await read(file), file).not.toMatch(/(?:^|[;{\s])--[\w-]+\s*:/m)
  })

  it('切面圖只經樣式變數引用，元件樣式不直接寫第 4 版圖檔的路徑', async () => {
    for (const file of files) {
      const source = await read(file)
      expect(source, file).not.toMatch(/v4\/|\.svg|url\(/)
    }
  })

  it('三級尺寸寫在樣式裡的值和上面的表相同，門檻看 .ppt-shell 容器寬度', async () => {
    const css = await read('map-page.css')
    for (const tier of BUILDING_TIERS.slice(1)) {
      const block = new RegExp(`@container ppt-shell \\(min-width: ${tier.minWidth}px\\)\\s*\\{\\s*\\.ppt-map-building\\s*\\{[^}]*height: ${tier.height}px;[^}]*margin-top: -${tier.raise}px;`)
      expect(css).toMatch(block)
    }
    expect(css).toMatch(/\.ppt-map-building\s*\{[^}]*width: 118px;[^}]*height: 76px;/)
    expect(css).not.toMatch(/@media[^{]*width/)
  })

  it('地圖區、按鈕、名牌、廣場不設會讓它們自成圖層的屬性（之後的淡影靠相乘疊色）', async () => {
    const css = await read('map-page.css')
    const rules = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)]
      .filter(([, selector]) => /\.ppt-map-(area|building|nameplate|plaza)/.test(selector))
    expect(rules.length).toBeGreaterThan(3)
    for (const [, selector, body] of rules) {
      expect(body, selector.trim()).not.toMatch(/\b(z-index|opacity|filter|transform|isolation|mix-blend-mode|will-change|contain)\s*:/)
    }
  })
})
