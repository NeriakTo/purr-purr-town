import { expect, it } from 'vitest'
import { readIslandLayout } from './island-layout.js'

function rect(x, y, width, height) {
  return { left: x, top: y, right: x + width, bottom: y + height, width, height }
}

function map({ visibility = 'visible', width = 818.25, attached = true } = {}) {
  const building = { getBoundingClientRect: () => rect(30.5, 50.25, 118, 100), dataset: { pptFunction: 'tasks' } }
  const plaza = { getBoundingClientRect: () => rect(200, 210, 132, 84) }
  const css = {
    visibility, borderLeftWidth: '1px', borderRightWidth: '2px',
    borderTopWidth: '2px', borderBottomWidth: '1px',
  }
  return {
    isConnected: attached,
    ownerDocument: { defaultView: { getComputedStyle: () => css } },
    getBoundingClientRect: () => rect(10, 20, width, 542.25),
    querySelectorAll: () => [building],
    querySelector: () => plaza,
  }
}

it('內框、腳點與廣場從實際 DOM 量小數，固定圖片尺寸由呼叫端傳入', () => {
  const area = map()
  const layout = readIslandLayout(area, { tasks: [83, 72], plaza: [106, 69] })
  expect(layout.width).toBe(815.25)
  expect(layout.height).toBe(539.25)
  expect(layout.buildings[0]).toMatchObject({
    u0: 19.5 / 815.25, v0: 28.25 / 539.25,
    footV: (150.25 - 1 - 22) / 539.25, imageWidth: 83,
  })
  expect(layout.plaza.imageWidth).toBe(106)
  expect(readIslandLayout(area).buildings[0].imageWidth).toBe(0)
  expect(readIslandLayout(area).key).not.toBe(layout.key)
})

it.each([{ visibility: 'hidden' }, { width: 3 }, { attached: false }])('無可視內框時回傳空值（%o）', options => {
  expect(readIslandLayout(map(options))).toBeNull()
})
