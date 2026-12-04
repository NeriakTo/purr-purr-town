import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRetryableImport, isDeferredLoadError } from './deferred-load.js'

const moduleUrl = 'http://localhost/assets/Passport-Abc123.js'

describe('延後載入', () => {
  afterEach(() => vi.unstubAllGlobals())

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
    const load = createRetryableImport(importer, () => moduleUrl, importer)

    const first = load()
    expect(load()).toBe(first)
    await expect(first).rejects.toThrow(failure.message)
    await expect(load()).resolves.toBe(module)
    await expect(load()).resolves.toBe(module)
    expect(importer).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['沒有網址', 'Importing a module script failed.'],
    ['含有網址', 'Failed to fetch dynamically imported module: http://127.0.0.1/assets/Other.js'],
  ])('模組錯誤%s時，連續重試皆使用目標檔的新網址', async (_name, message) => {
    vi.stubGlobal('window', { location: new URL(moduleUrl) })
    const failure = new TypeError(message)
    const module = { default: () => null }
    const importer = vi.fn().mockRejectedValue(failure)
    const retry = vi.fn().mockRejectedValueOnce(failure).mockResolvedValueOnce(module)
    const load = createRetryableImport(importer, () => moduleUrl, retry)

    await expect(load()).rejects.toThrow(message)
    await expect(load()).rejects.toThrow(message)
    await expect(load()).resolves.toBe(module)
    expect(importer).toHaveBeenCalledTimes(1)
    const urls = retry.mock.calls.map(([href]) => new URL(href))
    expect(urls.map(url => url.origin + url.pathname)).toEqual([moduleUrl, moduleUrl])
    const queries = urls.map(url => url.searchParams.get('ppt-retry'))
    expect(queries.every(Boolean)).toBe(true)
    expect(new Set(queries).size).toBe(2)
  })

  it('未辨識的錯誤原樣傳出，下一次呼叫可重新載入', async () => {
    const failure = new SyntaxError('Unexpected token')
    const module = { default: () => null }
    const importer = vi.fn().mockRejectedValueOnce(failure).mockResolvedValueOnce(module)
    const load = createRetryableImport(importer, () => moduleUrl, importer)

    await expect(load()).rejects.toBe(failure)
    await expect(load()).resolves.toBe(module)
    expect(importer).toHaveBeenCalledTimes(2)
  })
})
