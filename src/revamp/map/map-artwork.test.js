import { expect, it } from 'vitest'
import { mapArtworkUrl, readLiveIslandArtwork, readMapArtwork } from './map-artwork.js'
import { readIslandLayout } from './island-layout.js'
import { BUILDING_TIERS, MAP_FUNCTIONS } from './map-layout.js'

const codes = MAP_FUNCTIONS.map(({ code }) => code)

function fixture(height, visible = true, containerWidth = { 76: 1024, 100: 1180, 124: 1440 }[height]) {
  const box = (left, top, width, height) => ({
    left, top, width, height, right: left + width, bottom: top + height,
  })
  const buttons = codes.map((code, index) => ({
    dataset: { pptFunction: code },
    getClientRects: () => visible ? [box(100 + index, 150, 118, height)] : [],
    getBoundingClientRect: () => box(100 + index, 150, 118, height),
  }))
  const plaza = { getBoundingClientRect: () => box(250, 240, 132, 84) }
  const style = { visibility: 'visible', borderLeftWidth: '1px', borderTopWidth: '1px', borderRightWidth: '1px', borderBottomWidth: '1px' }
  return {
    isConnected: true,
    closest: () => ({ getBoundingClientRect: () => box(0, 0, containerWidth, 0) }),
    getClientRects: () => visible ? [box(40, 120, 818, 542)] : [],
    ownerDocument: { defaultView: { getComputedStyle: () => style } },
    getBoundingClientRect: () => box(40, 120, 818, 542),
    querySelector: selector => selector === '.ppt-map-plaza' ? plaza : buttons[0],
    querySelectorAll: () => buttons,
  }
}

it.each([
  [BUILDING_TIERS[0], [[42, 49], [41, 52], [43, 51], [39, 52], [22, 52], [44, 44], [42, 40], [44, 50], [43, 44]]],
  [BUILDING_TIERS[1], [[61, 72], [60, 76], [63, 75], [57, 76], [32, 76], [65, 65], [62, 59], [65, 73], [62, 65]]],
  [BUILDING_TIERS[2], [[81, 94], [79, 100], [83, 98], [75, 100], [42, 100], [85, 85], [81, 77], [85, 97], [82, 85]]],
])('測試模式舊 3D 的固定尺寸供九棟與廣場使用（高 $height）', ({ height }, expected) => {
  const area = fixture(height)
  const sizes = readLiveIslandArtwork(area)
  expect(Object.keys(sizes)).toEqual([...codes, 'plaza'])
  expect(codes.map(code => sizes[code])).toEqual(expected)
  expect(sizes.plaza).toEqual([104, 84])

  const layout = readIslandLayout(area, sizes)
  expect(layout.buildings.map(item => item.imageWidth)).toEqual(expected.map(([width]) => width))
  expect(layout.plaza.imageWidth).toBe(104)
  const defaults = readIslandLayout(area)
  expect(defaults.buildings.map(item => item.imageWidth)).toEqual(Array(9).fill(0))
  expect(defaults.plaza.imageWidth).toBe(0)
  expect(defaults.key).not.toBe(layout.key)
  expect(readIslandLayout(area, readLiveIslandArtwork(area)).key).toBe(layout.key)
})

it('隱藏的地圖沒有圖盒，九棟和廣場各有兩個由建置工具提供的圖檔網址', () => {
  expect(readLiveIslandArtwork(fixture(76, false))).toBeUndefined()
  expect(readMapArtwork(fixture(76, false))).toBeUndefined()
  for (const code of [...codes, 'plaza']) {
    const one = mapArtworkUrl(code, 1)
    const two = mapArtworkUrl(code, 2)
    expect(one).toContain(`${code}-1x`)
    expect(two).toContain(`${code}-2x`)
    expect(one).not.toEqual(two)
  }
})

it.each([[1179, 688], [1180, 844], [1439, 844], [1440, 1104]])('容器 %i 的插畫級距不依賴地標高度', (width, innerWidth) => {
  for (const height of [44, 76, 156]) {
    expect(readMapArtwork(fixture(height, true, width)).innerFrame[0]).toBe(innerWidth)
  }
})
