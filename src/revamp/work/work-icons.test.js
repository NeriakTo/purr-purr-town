import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { BACK_TO_LIST_LARGE_ICON, MAP_BUTTON_ICON, STUDENT_CHECKIN_ICON } from './work-icons.js'

// 工作畫面頁首新用到的 6 張立體小圖：設計稿的檔原樣複製（不重算、不縮、不改色）。
// 下面的雜湊是設計稿來源檔的 SHA-256；倉庫裡的檔要逐位元相同。九個功能的圖用 ui/icons/ 既有的檔，這裡不另外複製。
const iconsDir = new URL('./icons/', import.meta.url)

const SOURCE_SHA256 = {
  'map.png': '8415a07f2e50e7bb400db384ec42e9d5044b5c30723db7edae299ca69f19229e',
  'map@2x.png': '80bbc2469295ab293dd141d16d21e36f764ebdb6becb880c2ae10df850e83572',
  'student-checkin.png': '025743c8f4a249c8672bf10a9d032b2d2287b22291766804b89f885e67c7bfac',
  'student-checkin@2x.png': '47451d017b898c81c504980c18cdf0395a10c674659427bb127f626fd75dc41b',
  'back-to-list-wide.png': '576c5c25bbb3911950e62315b3e0a0a21be33922fa1021d9395b91de69b061ec',
  'back-to-list-wide@2x.png': '11116596eadad27e22c735e28c94b55f82e8d660fe63ecd982e905452409902a',
}

const BASE_SIZE = { map: [30, 24], 'student-checkin': [36, 26], 'back-to-list-wide': [36, 26] }

// PNG 檔頭的寬高（IHDR 第 16 到 23 位元組）。
function pngSize(buffer) {
  return [buffer.readUInt32BE(16), buffer.readUInt32BE(20)]
}

describe('工作畫面頁首的立體小圖', () => {
  it('資料夾裡恰好是這 6 個檔，和設計稿來源逐位元相同', async () => {
    const files = (await readdir(iconsDir)).sort()
    expect(files).toEqual(Object.keys(SOURCE_SHA256).sort())
    for (const [file, sha256] of Object.entries(SOURCE_SHA256)) {
      const content = await readFile(new URL(file, iconsDir))
      expect(createHash('sha256').update(content).digest('hex'), file).toBe(sha256)
    }
  })

  it('地圖 30×24、學生點收與返回列表 36×26，2 倍圖剛好兩倍大', async () => {
    for (const file of Object.keys(SOURCE_SHA256)) {
      const [width, height] = pngSize(await readFile(new URL(file, iconsDir)))
      const base = BASE_SIZE[file.replace(/(@2x)?\.png$/, '')]
      const scale = file.includes('@2x') ? 2 : 1
      expect([width, height], file).toEqual(base.map(value => value * scale))
    }
  })

  it('三組小圖的顯示尺寸照設計稿，1 倍與 2 倍各指到自己的檔', () => {
    const cases = [[MAP_BUTTON_ICON, 'map', 30, 24], [STUDENT_CHECKIN_ICON, 'student-checkin', 36, 26], [BACK_TO_LIST_LARGE_ICON, 'back-to-list-wide', 36, 26]]
    for (const [icon, name, width, height] of cases) {
      expect(icon).toMatchObject({ width, height })
      expect(String(icon.src), name).toMatch(new RegExp(`/${name}\\.png(?:\\?|$)`))
      expect(String(icon.src2x), name).toMatch(new RegExp(`/${name}@2x\\.png(?:\\?|$)`))
      expect(Object.isFrozen(icon), name).toBe(true)
    }
  })
})
