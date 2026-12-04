import { describe, expect, it, vi } from 'vitest'
import { createRetryableImport, isDeferredLoadError } from './deferred-load.js'

describe('延後載入', () => {
  it('辨識瀏覽器的模組載入與 Vite 的樣式載入錯誤', () => {
    for (const error of [
      new TypeError('Failed to fetch dynamically imported module: https://example.test/assets/Dialog.js'),
      new TypeError('error loading dynamically imported module: https://example.test/assets/Dialog.js'),
      new TypeError('Importing a module script failed.'),
      new Error('Unable to preload CSS for /assets/Dialog.css'),
    ]) expect(isDeferredLoadError(error), error.message).toBe(true)
  })

  it('排除模組評估、元件及非 Error 值', () => {
    for (const error of [
      new TypeError('Cannot read properties of undefined'),
      new SyntaxError('Unexpected token'),
      new Error('元件錯誤：Unable to preload CSS for /assets/Dialog.css'),
      'Importing a module script failed.',
      null,
    ]) expect(isDeferredLoadError(error)).toBe(false)
  })

  it('共用進行中的匯入，載入失敗後重試並保留成功結果', async () => {
    const failure = new TypeError('Importing a module script failed.')
    const module = { default: () => null }
    const importer = vi.fn().mockRejectedValueOnce(failure).mockResolvedValueOnce(module)
    const load = createRetryableImport(importer)

    const first = load()
    expect(load()).toBe(first)
    await expect(first).rejects.toThrow(failure.message)
    await expect(load()).resolves.toBe(module)
    await expect(load()).resolves.toBe(module)
    expect(importer).toHaveBeenCalledTimes(2)
  })
})
