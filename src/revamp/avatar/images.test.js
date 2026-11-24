import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import catalog from './avatar-catalog.json'

// 頭像圖檔：名單 × 尺寸表的每個檔都在、是無失真 WebP、寬高正確，清單的雜湊和檔案相同。
// 應有的檔由名單與尺寸表算出來（不是讀資料夾），少一個檔這裡就會失敗。
// 寬高從 WebP 檔頭讀，不靠影像套件。
const imagesDir = fileURLToPath(new URL('./images/', import.meta.url))
const MANIFEST = 'manifest.json'

function expectedFiles() {
  return catalog.avatars.flatMap(({ key }) => catalog.sizes.flatMap(size => [
    { key, size, scale: 1, pixels: size, file: `${key}-${size}.webp` },
    { key, size, scale: 2, pixels: size * 2, file: `${key}-${size * 2}.webp` },
  ]))
}

// 無失真 WebP 的簡單格式：RIFF 檔頭、WEBP、VP8L 區塊。VP8L 區塊的資料以 0x2F 開頭，
// 接著 32 位元小端序：寬減 1（14 位元）、高減 1（14 位元）、透明（1 位元）、版本（3 位元，須為 0）。
// 不是這個格式（有失真的 VP8、延伸格式 VP8X、壞檔）一律回 null。
function readLosslessWebp(buffer) {
  if (buffer.length < 25) return null
  if (buffer.toString('latin1', 0, 4) !== 'RIFF' || buffer.toString('latin1', 8, 12) !== 'WEBP') return null
  if (buffer.readUInt32LE(4) !== buffer.length - 8) return null
  if (buffer.toString('latin1', 12, 16) !== 'VP8L' || buffer[20] !== 0x2f) return null
  const bits = buffer.readUInt32LE(21)
  if (bits >>> 29 !== 0) return null
  return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1, alpha: ((bits >>> 28) & 1) === 1 }
}

const sha256 = content => createHash('sha256').update(content).digest('hex')

function webpHeader(chunk, payload) {
  const body = Buffer.concat([Buffer.from('WEBP', 'latin1'), Buffer.from(chunk, 'latin1'), Buffer.alloc(4), payload])
  const head = Buffer.alloc(8)
  head.write('RIFF', 0, 'latin1')
  head.writeUInt32LE(body.length, 4)
  return Buffer.concat([head, body])
}

function losslessPayload(width, height, version = 0) {
  const payload = Buffer.alloc(5)
  payload[0] = 0x2f
  payload.writeUInt32LE(((width - 1) | ((height - 1) << 14) | (version << 29)) >>> 0, 1)
  return payload
}

describe('頭像圖檔', () => {
  it('名單 × 尺寸表的每個檔都在，資料夾裡沒有多的檔', async () => {
    const expected = expectedFiles().map(entry => entry.file)
    expect(expected).toHaveLength(catalog.avatars.length * catalog.sizes.length * 2)
    const present = (await readdir(imagesDir)).filter(name => !name.startsWith('.'))
    expect(present.filter(name => name !== MANIFEST).sort()).toEqual([...expected].sort())
    expect(present).toContain(MANIFEST)
  })

  it('每個檔都是無失真 WebP、沒有透明通道，寬高從檔頭讀是 1 倍或 2 倍的尺寸', async () => {
    for (const { file, pixels } of expectedFiles()) {
      const header = readLosslessWebp(await readFile(`${imagesDir}${file}`))
      expect(header, `${file} 不是無失真 WebP`).not.toBeNull()
      expect(header, file).toEqual({ width: pixels, height: pixels, alpha: false })
    }
  })

  it('清單照名單順序，逐筆的檔名、位元組數、SHA-256 和檔案相同', async () => {
    const manifest = JSON.parse(await readFile(`${imagesDir}${MANIFEST}`, 'utf8'))
    expect(manifest.sizes).toEqual(catalog.sizes)
    expect(manifest.pillow).toMatch(/^\d+\.\d+\.\d+$/)
    expect(manifest.avatars.map(entry => entry.key)).toEqual(catalog.avatars.map(entry => entry.key))
    const listed = manifest.avatars.flatMap(entry => entry.files.map(file => ({ key: entry.key, ...file })))
    expect(listed.map(({ key, size, scale, pixels, file }) => ({ key, size, scale, pixels, file }))).toEqual(expectedFiles())
    for (const entry of manifest.avatars) {
      expect(entry.source.file, entry.key).toBe(`${entry.key}.png`)
      expect(entry.source.sha256, entry.key).toMatch(/^[0-9a-f]{64}$/)
    }
    let total = 0
    for (const { file, bytes, sha256: listedHash } of listed) {
      const content = await readFile(`${imagesDir}${file}`)
      expect(bytes, file).toBe(content.length)
      expect(listedHash, file).toBe(sha256(content))
      total += content.length
    }
    expect(manifest.totalBytes).toBe(total)
  })

  it('檔頭判斷：有失真、延伸格式、版本不對、長度不符都不算（對照組）', () => {
    expect(readLosslessWebp(webpHeader('VP8L', losslessPayload(40, 40)))).toEqual({ width: 40, height: 40, alpha: false })
    expect(readLosslessWebp(webpHeader('VP8L', losslessPayload(80, 64)))).toEqual({ width: 80, height: 64, alpha: false })
    expect(readLosslessWebp(webpHeader('VP8 ', losslessPayload(40, 40)))).toBeNull()
    expect(readLosslessWebp(webpHeader('VP8X', losslessPayload(40, 40)))).toBeNull()
    expect(readLosslessWebp(webpHeader('VP8L', losslessPayload(40, 40, 1)))).toBeNull()
    expect(readLosslessWebp(Buffer.concat([webpHeader('VP8L', losslessPayload(40, 40)), Buffer.alloc(2)]))).toBeNull()
    expect(readLosslessWebp(Buffer.from('not a webp file at all, just text'))).toBeNull()
  })
})
