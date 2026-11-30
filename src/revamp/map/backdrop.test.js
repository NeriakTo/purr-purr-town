import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { expect, it } from 'vitest'
import { MAP_FUNCTIONS, buildingTier, illustratedLayout } from './map-layout.js'

const read = path => readFileSync(new URL(path, import.meta.url))
const sha256 = value => createHash('sha256').update(value).digest('hex')
const manifest = JSON.parse(read('./backdrop/manifest.json'))
const codes = [...MAP_FUNCTIONS.map(({ code }) => code), 'plaza']
const commonSources = [
  './MapPage.jsx', './MapDecoration.jsx', './map-decoration.js', './map-page.css',
  '../App.jsx', '../app/app.css', '../ui/tokens.css',
]
const islandSources = ['./TownMap.jsx', './map-layout.js', './map-artwork.js']
const sourceFingerprints = paths => paths.map(path => [path, sha256(read(path))])
const artworkFingerprints = codes => codes.flatMap(code => [1, 2].map(density => {
  const file = `${code}-${density}x.webp`
  return [file, sha256(read('./artwork/' + file))]
}))

function sceneFingerprint(asset) {
  const inputs = [manifest.fingerprintVersion, sourceFingerprints(commonSources)]
  if (asset.kind === 'band') return sha256(JSON.stringify([...inputs, artworkFingerprints(['shop'])]))
  const tier = buildingTier(asset.containerWidth)
  return sha256(JSON.stringify([
    ...inputs, sourceFingerprints(islandSources), tier.minWidth, illustratedLayout(tier),
    artworkFingerprints(codes), asset.containerWidth, asset.innerFrame,
  ]))
}

// 先核對檔頭，瀏覽器測試另外以 HTMLImageElement.decode() 驗證完整圖檔。
function webpHeader(buffer) {
  expect(buffer.toString('ascii', 0, 4)).toBe('RIFF')
  expect(buffer.readUInt32LE(4) + 8).toBe(buffer.length)
  expect(buffer.toString('ascii', 8, 12)).toBe('WEBP')
  if (buffer.toString('ascii', 12, 16) === 'VP8L') {
    expect(buffer[20]).toBe(0x2f)
    const bits = buffer.readUInt32LE(21)
    return [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1, Boolean(bits & (1 << 28))]
  }
  expect(buffer.toString('ascii', 12, 16)).toBe('VP8 ')
  expect([...buffer.subarray(23, 26)]).toEqual([0x9d, 0x01, 0x2a])
  return [buffer.readUInt16LE(26) & 0x3fff, buffer.readUInt16LE(28) & 0x3fff, false]
}

it('靜態底圖檔名和清單逐一對應', () => {
  const files = readdirSync(new URL('./backdrop/', import.meta.url)).filter(file => file.endsWith('.webp'))
  expect(files.length).toBeGreaterThan(0)
  expect(manifest.assets.map(asset => asset.file).sort()).toEqual(files.sort())
})

it.each(manifest.assets)('$file 的場景輸入及圖檔與清單相符', asset => {
  const message = `請重出 ${asset.file} 並更新成品清單`
  expect(sceneFingerprint(asset), message).toBe(asset.sceneSha256)
  const image = read('./backdrop/' + asset.file)
  expect(image.byteLength, message).toBe(asset.bytes)
  expect(sha256(image), message).toBe(asset.sha256)
  expect(webpHeader(image), message).toEqual([asset.width, asset.height, false])
})

it.each(manifest.assets)('$file 未超過位元組上限', asset => {
  const message = `${asset.file} 的位元組上限必須是有限數值`
  expect(Number.isFinite(asset.byteLimit), message).toBe(true)
  const bytes = read('./backdrop/' + asset.file).byteLength
  expect(bytes, `${asset.file} 超過位元組上限`).toBeLessThanOrEqual(asset.byteLimit)
})

it('十個地標的兩種密度與清單相符，且各密度合計低於上限', () => {
  const files = readdirSync(new URL('./artwork/', import.meta.url)).filter(file => file.endsWith('.webp'))
  expect(manifest.artwork.map(asset => asset.file).sort()).toEqual(files.sort())
  for (const density of [1, 2]) {
    const assets = manifest.artwork.filter(asset => asset.density === density)
    expect(assets.map(asset => asset.file).sort()).toEqual(codes.map(code => `${code}-${density}x.webp`).sort())
    let total = 0
    for (const { file, width, height, bytes, sha256: expectedHash } of assets) {
      const image = read('./artwork/' + file)
      expect(image.byteLength, file).toBe(bytes)
      expect(sha256(image), file).toBe(expectedHash)
      expect(webpHeader(image), file).toEqual([width, height, true])
      total += image.byteLength
    }
    expect(Number.isFinite(manifest.artworkByteLimits[density])).toBe(true)
    expect(total).toBeLessThanOrEqual(manifest.artworkByteLimits[density])
  }
})
