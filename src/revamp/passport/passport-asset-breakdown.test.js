import { describe, expect, it } from 'vitest'
import * as passport from './passport-model.js'

describe('護照資產依舊版匯率拆分', () => {
  const currency = { tier1Rate: 100, tier2Rate: 1000 }
  it.each([
    [1520, [['tier2', 1], ['tier1', 5], ['base', 20]]],
    [1500, [['tier2', 1], ['tier1', 5]]],
    [50, [['base', 50]]],
    [1000, [['tier2', 1]]],
    [0, []],
    [-13, []],
    [undefined, []],
    [null, []],
    [NaN, []],
    [Infinity, []],
  ])('餘額 %s 顯示應列的拆分', (balance, expected) => {
    expect(passport.passportAssetBreakdown(balance, currency)).toEqual(expected)
  })

  it('使用班級自訂的兩層匯率', () => {
    expect(passport.passportAssetBreakdown(299, { tier1Rate: 50, tier2Rate: 200 }))
      .toEqual([['tier2', 1], ['tier1', 1], ['base', 49]])
  })
})
