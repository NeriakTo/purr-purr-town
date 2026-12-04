const cssPrefix = 'Unable to preload CSS for '
const cssFailure = /^Unable to preload CSS for \S+\.css(?:\?\S+)?$/
const moduleFailure = /^(?:Failed to fetch dynamically imported module|error loading dynamically imported module): (\S+)$/

export function isDeferredLoadError(error) {
  return (error instanceof Error && cssFailure.test(error.message)) || (error instanceof TypeError && (
    moduleFailure.test(error.message) || error.message === 'Importing a module script failed.'
  ))
}

export class DeferredLoadError extends Error {
  constructor(cause) {
    super(cause.message, { cause })
    this.offline = globalThis.navigator?.onLine === false
  }
}

function retryUrl(href, attempt) {
  const url = new URL(href, window.location.href)
  if (url.origin !== window.location.origin) return null
  url.searchParams.set('ppt-retry', attempt)
  return url.href
}

function moduleRetryUrl(error, attempt) {
  const href = error instanceof TypeError && error.message.match(moduleFailure)?.[1]
  return href ? retryUrl(href, attempt) : null
}

function reloadStylesheet(error, attempt) {
  const href = new URL(error.message.slice(cssPrefix.length), window.location.href).href
  const failed = [...document.querySelectorAll('link[rel="stylesheet"]')].find(link => link.href === href)
  const url = retryUrl(href, attempt)
  if (!failed || !url) throw error

  // Vite 記得曾插入這張樣式表。替換原連結並等到載入完成，保留樣式順序及 CSP 屬性。
  return new Promise((resolve, reject) => {
    const replacement = failed.cloneNode(false)
    replacement.href = url
    replacement.addEventListener('load', resolve, { once: true })
    replacement.addEventListener('error', () => reject(new Error(cssPrefix + url)), { once: true })
    failed.replaceWith(replacement)
  })
}

export function createRetryableImport(importModule) {
  let pending
  let lastFailure
  let attempt = 0

  async function load() {
    if (!lastFailure) return importModule()
    attempt += 1
    if (!cssFailure.test(lastFailure.message)) {
      // 瀏覽器可能記住同一個模組網址的網路失敗。重新開啟時用新網址匯入。
      const url = moduleRetryUrl(lastFailure, attempt)
      return url ? import(url) : importModule()
    }

    await reloadStylesheet(lastFailure, attempt)
    try {
      return await importModule()
    } catch (error) {
      // 離線時樣式與模組可能同時失敗。修好樣式後，在同一次重開重試模組。
      const url = moduleRetryUrl(error, attempt)
      if (!url) throw error
      return import(url)
    }
  }

  return () => {
    pending ??= load().catch(error => {
      if (!isDeferredLoadError(error)) throw error
      pending = undefined
      lastFailure = error
      throw new DeferredLoadError(error)
    })
    return pending
  }
}
