import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { PROJECTION_ICON, TODAY_ICON } from './today-icons.js'

// 今日任務新用到的 4 張立體小圖：設計稿的檔原樣複製（不重算、不縮、不改色）。
// 下面是設計稿來源檔的 SHA-256（第 4 版圖示資料夾與 3D 圖示資料夾兩處相同）。
const iconsDir = new URL('./icons/', import.meta.url)

const SOURCE_SHA256 = {
  'today-tasks.png': '2474406401827fc0cf946a9b046afdb81448d15094a6419525ffa5cff72bf09d',
  'today-tasks@2x.png': '730eb2eb416505ac4a4d7b8f8465071dbf0d9201723a837289bb1e9e4d424011',
  'projection.png': '237eb84433d468f04b9b2f17a05099a1b51b215c8bab60e100cdc3998aa776cf',
  'projection@2x.png': '767c0b5f372034d22e64c7495875970d8c8a92d3464e90b236ee750880dc9003',
}

const pngSize = buffer => [buffer.readUInt32BE(16), buffer.readUInt32BE(20)]

describe('今日任務的立體小圖', () => {
  it('資料夾裡恰好是這 4 個檔，和設計稿來源逐位元相同', async () => {
    expect((await readdir(iconsDir)).sort()).toEqual(Object.keys(SOURCE_SHA256).sort())
    for (const [file, sha256] of Object.entries(SOURCE_SHA256)) {
      const content = await readFile(new URL(file, iconsDir))
      expect(createHash('sha256').update(content).digest('hex'), file).toBe(sha256)
    }
  })

  it('兩張都是 20×20，2 倍圖剛好兩倍大', async () => {
    for (const file of Object.keys(SOURCE_SHA256)) {
      const size = file.includes('@2x') ? 40 : 20
      expect(pngSize(await readFile(new URL(file, iconsDir))), file).toEqual([size, size])
    }
  })

  it('匯出 1 倍與 2 倍兩個網址和顯示尺寸 20', () => {
    for (const icon of [TODAY_ICON, PROJECTION_ICON]) {
      expect(icon.size).toBe(20)
      expect(icon.src).toEqual(expect.any(String))
      expect(icon.src2x).toEqual(expect.any(String))
      expect(icon.src).not.toBe(icon.src2x)
    }
  })
})
