import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import postcss from 'postcss'
import { expect, it } from 'vitest'
import { readIslandPalette } from './island-palette.js'
import { readMapArtwork } from './map-artwork.js'
import { BUILDING_POSITIONS, MAP_FUNCTIONS, PLAZA_POSITION, buildingTier } from './map-layout.js'

const read = path => readFileSync(new URL(path, import.meta.url))
const sha256 = value => createHash('sha256').update(value).digest('hex')
const manifest = JSON.parse(read('./backdrop/manifest.json'))
const tokens = postcss.parse(read('../ui/tokens.css').toString('utf8'))

function paletteInputs() {
  const names = new Set()
  readIslandPalette({
    ownerDocument: { defaultView: { getComputedStyle: () => ({
      getPropertyValue: name => {
        names.add(name)
        return name
      },
    }) } },
  })
  // 保留宣告次序、範圍及間接引用，避免不同覆寫規則算出同一份指紋。
  for (const name of names) {
    tokens.walkDecls(name, declaration => {
      for (const match of declaration.value.matchAll(/var\(\s*(--[\w-]+)/g)) names.add(match[1])
    })
  }
  const declarations = []
  tokens.walkDecls(declaration => {
    if (!names.has(declaration.prop)) return
    const scope = []
    for (let node = declaration.parent; node.type !== 'root'; node = node.parent) {
      scope.unshift(node.selector ?? [node.name, node.params])
    }
    declarations.push([scope, declaration.prop, declaration.value, Boolean(declaration.important)])
  })
  return [sha256(read('./island-palette.js')), declarations]
}

const palette = paletteInputs()
const shopArt = ['shop-1x.webp', 'shop-2x.webp'].map(file => sha256(read('./artwork/' + file)))
const sceneSources = [
  './island-terrain.js', './island-parts.js', './island-scene.js', './island-layout.js',
  './TownMap.jsx', './MapPage.jsx', './map-page.css', '../App.jsx', '../app/app.css', '../ui/tokens.css',
]
const scene = sceneSources.map(path => sha256(read(path)))

function sceneFingerprint(asset) {
  if (asset.kind === 'band') return sha256(JSON.stringify([palette, shopArt]))
  const tier = buildingTier(asset.containerWidth)
  const artwork = readMapArtwork({
    querySelector: () => ({
      getClientRects: () => [{}],
      getBoundingClientRect: () => ({ height: tier.height }),
    }),
  })
  const positions = MAP_FUNCTIONS.map(({ code }) => [code, BUILDING_POSITIONS[code]])
  const inputs = [palette, scene, tier, artwork, positions, PLAZA_POSITION, asset.containerWidth, asset.innerFrame]
  return sha256(JSON.stringify(inputs))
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
})

it.each(manifest.assets)('$file 未超過位元組上限', asset => {
  const message = `${asset.file} 的位元組上限必須是有限數值`
  expect(Number.isFinite(asset.byteLimit), message).toBe(true)
  const bytes = read('./backdrop/' + asset.file).byteLength
  expect(bytes, `${asset.file} 超過位元組上限`).toBeLessThanOrEqual(asset.byteLimit)
})
