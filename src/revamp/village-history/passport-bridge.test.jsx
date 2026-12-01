import { expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

it('護照將舊資料補登轉接到共用提問，並符合薄轉接的行數上限', () => {
  const passport = readFileSync(new URL('../passport/Passport.jsx', import.meta.url), 'utf8')
  const tasks = readFileSync(new URL('../passport/PassportTasks.jsx', import.meta.url), 'utf8')
  expect(passport).toContain('village-history/')
  expect(passport.split('\n').length - 1).toBeLessThanOrEqual(800)
  expect(tasks).toMatch(/openLegacy/)
})
