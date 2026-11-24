import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { FUNCTIONS } from '../app/functions.js'
import { BACK_TO_LIST_ICON, FUNCTION_ICONS } from './map-icons.js'

// 立體小圖：設計稿的 20 個檔原樣複製（九個功能 36×26、返回列表 18×20，各有 2 倍圖），不重算、不縮、不改色。
// 下面的雜湊是設計稿來源檔的 SHA-256；倉庫裡的檔要逐位元相同。
const iconsDir = new URL('../ui/icons/', import.meta.url)

const SOURCE_SHA256 = {
  'tasks.png': '423c1ec52703cbefde796fc1099ba422901e3582e2b1a7e2fbb2fc295b2c88a8',
  'tasks@2x.png': '7a59e56bcc7125fe4953750a10dd8ab89f319a964a3d8bf85a0e78331a9d6648',
  'history.png': 'd8c712c0f66e3fb3f66f9c2db65d22178adeda6c99e4430545221dd6bc575b63',
  'history@2x.png': '82018f9fe39310fcd75d501806ea36250a458ecbb8e115c4f858dff408ef3c5b',
  'shop.png': 'e1669410792e5d6956f0ef727f9e5a9796ec151bd9aea0dcda6e554a8cd40c78',
  'shop@2x.png': '8ce7d80d65a380049a63f19e7dd89c670dfee84da9ccf6bdba41d4a1ead7635f',
  'wealth.png': 'ff32a95a412a8a97182979e421df109e7d47c99b1a8ac4280a1c128441c0d678',
  'wealth@2x.png': '948cead8a934cbeb6b6c0ae9b33ef22f1dcf6b26c5c46d5e077fa5a24b594e65',
  'tools.png': '9e512b2a7fc617e086182fdb6892c66d6ee5dfbf2269433032dab55523909c02',
  'tools@2x.png': '8d0137e6b1fc9e802b3a326cbde3555fb1daf1860a917360dfc7ceff5531ca66',
  'seating.png': 'c20e358b38a766504fb2af72cdce1cf9e20c6e8d73fec6d3f68c4fd5e9bacb15',
  'seating@2x.png': 'cbcc4be6d06333d7f5e2ea339a4e716baa55adc20a393d8ec4166772b0a7799e',
  'squads.png': '852b0e80a7e60e7c482ca9c09a45e25d46e41f8c2c19702501a17285371a9ebf',
  'squads@2x.png': '3088aa2ee3f46cdcfb96ef051c10bde99582a27f4e2d744894ab048e23358aed',
  'comments.png': '6d65185fa059825158a0ea9c7817806230096a8f1258d997cd0315f02b9126d0',
  'comments@2x.png': '5dd172bf631a37370147476e2efea3d51d4eeb61873ddebed0a38ef728c1deeb',
  'settings.png': '41eca518ead9e1d6a02607f73d23e39f679939a6948046bd5ba51a91dd576969',
  'settings@2x.png': 'd7000fb93cc8e4b48a3113c414c02bf18e8e9cf2eaa5b0b54b230b5ae11a21f0',
  'back-to-list.png': '3427914a5b17e885d6d3b9f6b210c34a6f8bc9b7a21ea6705f532bf7f235cf23',
  'back-to-list@2x.png': '30ca4a677f30bde86ca9520f086344d03d44483c13f02a567ab0d3da2efb0bf2',
}

// PNG 檔頭的寬高（IHDR 第 16 到 23 位元組）。
function pngSize(buffer) {
  return [buffer.readUInt32BE(16), buffer.readUInt32BE(20)]
}

describe('立體小圖', () => {
  it('資料夾裡恰好是這 20 個檔，和設計稿來源逐位元相同', async () => {
    const files = (await readdir(iconsDir)).sort()
    expect(files).toEqual(Object.keys(SOURCE_SHA256).sort())
    for (const [file, sha256] of Object.entries(SOURCE_SHA256)) {
      const content = await readFile(new URL(file, iconsDir))
      expect(createHash('sha256').update(content).digest('hex'), file).toBe(sha256)
    }
  })

  it('九個功能 36×26、返回列表 18×20，2 倍圖剛好兩倍大', async () => {
    for (const file of Object.keys(SOURCE_SHA256)) {
      const [width, height] = pngSize(await readFile(new URL(file, iconsDir)))
      const base = file.startsWith('back-to-list') ? [18, 20] : [36, 26]
      const scale = file.includes('@2x') ? 2 : 1
      expect([width, height], file).toEqual(base.map(value => value * scale))
    }
  })

  it('開視窗的九個功能每個都有一組小圖，順序與代號和功能代號表相同', () => {
    const dialogCodes = FUNCTIONS.filter(item => item.kind === 'dialog').map(item => item.code)
    expect(Object.keys(FUNCTION_ICONS)).toEqual(dialogCodes)
    for (const code of dialogCodes) {
      const icon = FUNCTION_ICONS[code]
      expect(icon, code).toMatchObject({ width: 36, height: 26 })
      expect(icon.src, code).toMatch(new RegExp(`/${code}\\.png`))
      expect(icon.src2x, code).toMatch(new RegExp(`/${code}@2x\\.png`))
    }
    expect(BACK_TO_LIST_ICON).toMatchObject({ width: 18, height: 20 })
    expect(BACK_TO_LIST_ICON.src).toMatch(/\/back-to-list\.png/)
    expect(BACK_TO_LIST_ICON.src2x).toMatch(/\/back-to-list@2x\.png/)
  })
})
