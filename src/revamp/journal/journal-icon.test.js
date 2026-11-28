import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

it.each([
  ['village-journal.png', 'ee94c7605dfb22d0fc62ef4f4c43a78ebed3a654bd7f718cdbd079f463b85494'],
  ['village-journal@2x.png', '45f2a8e142c66866cbe848ba91e3726a515738f7dd24f7b65b82d9650307b783'],
])('%s 和設計圖檔逐位元相同', (name, hash) => {
  const bytes = readFileSync(new URL(`./icons/${name}`, import.meta.url))
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(hash)
})
