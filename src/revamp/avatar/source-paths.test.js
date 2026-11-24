import { readdir, readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// 頭像圖檔的網址一律經建置工具匯入取得：測試建置的網址路徑是 /，正式建置是 /purr-purr-town/，
// 原始碼裡寫死的路徑在測試會過、正式站會壞。這裡只讀原始檔字串，不執行任何模組。
const root = fileURLToPath(new URL('../../..', import.meta.url))
const revampRoot = join(root, 'src', 'revamp')
const SOURCE_EXTENSIONS = ['.js', '.jsx', '.css', '.html']
const isTestFile = file => /\.test\.[jt]sx?$/.test(file) || /\.test-helper\.[jt]sx?$/.test(file)

// 寫死的頭像圖檔路徑：任何以 .webp 結尾的字串片段（含組字串用的「-40.webp」「.webp」），
// 除非是交給建置工具展開的萬用字元樣式（含 *）；以及指到頭像圖檔資料夾的路徑。
const WEBP_TOKEN = /[^\s'"`()]*\.webp\b/g
const IMAGES_DIR_PATH = /avatar\/images\//

function hardCodedImagePaths(source) {
  const found = [...source.matchAll(WEBP_TOKEN)].map(match => match[0]).filter(token => !token.includes('*'))
  for (const line of source.split('\n')) {
    if (IMAGES_DIR_PATH.test(line)) found.push(line.trim())
  }
  return found
}

async function listSourceFiles(dir) {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true })
  return entries
    .filter(entry => entry.isFile() && SOURCE_EXTENSIONS.some(extension => entry.name.endsWith(extension)))
    .map(entry => join(entry.parentPath, entry.name))
    .filter(file => !isTestFile(file))
    .sort()
}

describe('頭像圖檔的網址', () => {
  it('src/revamp/ 底下非測試的原始碼沒有寫死的頭像圖檔路徑', async () => {
    const files = await listSourceFiles(revampRoot)
    expect(files.length).toBeGreaterThan(0)
    const violations = []
    for (const file of files) {
      for (const token of hardCodedImagePaths(await readFile(file, 'utf8'))) {
        violations.push(`${relative(root, file)}：${token}`)
      }
    }
    expect(violations).toEqual([])
  })

  it('寫死路徑的判斷抓得到各種寫法，交給建置工具的萬用字元樣式不算（對照組）', () => {
    const flagged = [
      "const url = '/avatar/images/cat-40.webp'",
      'const url = `./images/${key}-80.webp`',
      "img.src = '/purr-purr-town/assets/fox-40-abc123.webp'",
      "const url = base + key + '.webp'",
      "const dir = 'src/revamp/avatar/images/'",
      'new URL(`./images/${key}-40.webp`, import.meta.url)',
    ]
    for (const sample of flagged) expect(hardCodedImagePaths(sample), sample).not.toEqual([])
    const allowed = [
      "const files = import.meta.glob('./images/*.webp', { eager: true, query: '?no-inline', import: 'default' })",
      "// 頭像圖是 WebP 無失真格式",
      "import { avatarImageUrls } from './image-urls.js'",
    ]
    for (const sample of allowed) expect(hardCodedImagePaths(sample), sample).toEqual([])
  })
})
