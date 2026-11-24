import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { HOME_STUDY_ICON, PLAZA_ICON } from './plaza-icons.js'

// 村民廣場新用到的 4 張立體小圖：設計稿的檔原樣複製（不重算、不縮、不改色）。
// 下面是設計稿來源檔的 SHA-256：村民廣場來自第 4 版圖示資料夾，在家自學來自 3D 圖示資料夾（第 4 版沒有這一張）。
const iconsDir = new URL('./icons/', import.meta.url)

const SOURCE_SHA256 = {
  'village-plaza.png': 'c353e2e4e3765118ffcf705db3e289de36f7d2d63affe9f3af1b1fbbb1ad4a7a',
  'village-plaza@2x.png': 'dbf1e4ca89766f6704b75ff89e8d3a71c43c9a0fb47a0421c6ea08deccd6a72e',
  'home-study.png': '04799cb60f54fc90741edd17c48a00030116e3a2c9c1f6d25e94bbba4f8c87af',
  'home-study@2x.png': 'fd5c6c61eadc215096d07b258f2661f4cdca73e4289a89feea45b8df90af1639',
}

const BASE_SIZE = { 'village-plaza': 20, 'home-study': 16 }
const pngSize = buffer => [buffer.readUInt32BE(16), buffer.readUInt32BE(20)]

describe('村民廣場的立體小圖', () => {
  it('資料夾裡恰好是這 4 個檔，和設計稿來源逐位元相同', async () => {
    expect((await readdir(iconsDir)).sort()).toEqual(Object.keys(SOURCE_SHA256).sort())
    for (const [file, sha256] of Object.entries(SOURCE_SHA256)) {
      const content = await readFile(new URL(file, iconsDir))
      expect(createHash('sha256').update(content).digest('hex'), file).toBe(sha256)
    }
  })

  it('村民廣場 20×20、在家自學 16×16，2 倍圖剛好兩倍大', async () => {
    for (const file of Object.keys(SOURCE_SHA256)) {
      const size = BASE_SIZE[file.replace(/(@2x)?\.png$/, '')] * (file.includes('@2x') ? 2 : 1)
      expect(pngSize(await readFile(new URL(file, iconsDir))), file).toEqual([size, size])
    }
  })

  it('匯出 1 倍與 2 倍兩個網址和顯示尺寸', () => {
    expect(PLAZA_ICON).toMatchObject({ size: 20 })
    expect(HOME_STUDY_ICON).toMatchObject({ size: 16 })
    for (const icon of [PLAZA_ICON, HOME_STUDY_ICON]) {
      expect(icon.src).toEqual(expect.any(String))
      expect(icon.src2x).toEqual(expect.any(String))
      expect(icon.src).not.toBe(icon.src2x)
    }
  })
})
