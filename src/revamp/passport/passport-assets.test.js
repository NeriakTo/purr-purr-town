import { expect, it } from 'vitest'
import { passportAssetAmount } from './passport-model.js'

it.each([
  [-1000, 0, 0],
  [-150, 0, 0],
  [-100, 0, 0],
  [-13, 0, 0],
  [-0, 0, 0],
  [0, 0, 0],
  [99, 0, 0],
  [100, 1, 0],
  [1280, 12, 1],
  [undefined, null, null],
  [null, null, null],
  [NaN, null, null],
  [Infinity, null, null],
  [-Infinity, null, null],
])('餘額 %s 依兩層預設匯率各自換算', (balance, fish, cookie) => {
  expect(passportAssetAmount(balance, 100)).toBe(fish)
  expect(passportAssetAmount(balance, 1000)).toBe(cookie)
})

it('依指定的自訂匯率各自向下取整', () => {
  expect(passportAssetAmount(299, 50)).toBe(5)
  expect(passportAssetAmount(299, 200)).toBe(1)
})
