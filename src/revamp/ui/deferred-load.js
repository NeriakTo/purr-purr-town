const cssPrefix = 'Unable to preload CSS for '
const cssFailure = /^Unable to preload CSS for \S+\.css(?:\?\S+)?$/
const moduleFailure = /^(?:Failed to fetch dynamically imported module|error loading dynamically imported module): \S+$/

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

function retryUrl(url, attempt) {
  url.searchParams.set('ppt-retry', attempt)
  return url.href
}

function reloadStylesheet(error, attempt) {
  const href = new URL(error.message.slice(cssPrefix.length), window.location.href)
  const failed = [...document.querySelectorAll('link[rel="stylesheet"]')].find(link => link.href === href.href)
  if (!failed || href.origin !== window.location.origin) throw error
  const url = retryUrl(href, attempt)

  // Vite 記得曾插入這張樣式表。替換原連結並等到載入完成，保留樣式順序及 CSP 屬性。
  return new Promise((resolve, reject) => {
    const replacement = failed.cloneNode(false)
    replacement.href = url
    replacement.addEventListener('load', resolve, { once: true })
    replacement.addEventListener('error', () => reject(new Error(cssPrefix + url)), { once: true })
    failed.replaceWith(replacement)
  })
}

export function createRetryableImport(importModule, getModuleUrl, importFromUrl = url => import(url)) {
  let pending
  let stylesheetFailure
  let attempt = 0

  function retryModule() {
    // 瀏覽器可能記住模組失敗。重試使用同一個建置檔的新網址。
    return importFromUrl(retryUrl(new URL(getModuleUrl()), attempt))
  }

  async function load() {
    if (attempt === 0) return importModule()
    if (!stylesheetFailure) return retryModule()

    await reloadStylesheet(stylesheetFailure, attempt)
    try {
      return await importModule()
    } catch (error) {
      // 離線時樣式與模組可能同時失敗。修好樣式後，在同一次重開重試模組。
      if (!isDeferredLoadError(error) || cssFailure.test(error.message)) throw error
      return retryModule()
    }
  }

  return () => {
    pending ??= load().catch(error => {
      pending = undefined
      attempt += 1
      const deferredFailure = isDeferredLoadError(error)
      stylesheetFailure = deferredFailure && cssFailure.test(error.message) ? error : undefined
      if (!deferredFailure) throw error
      throw new DeferredLoadError(error)
    })
    return pending
  }
}
