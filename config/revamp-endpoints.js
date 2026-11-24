export const BACKEND_ORIGIN_ENV = 'PPT_BACKEND_ORIGIN'
export const GAS_URL_ENV = 'PPT_GAS_URL'

function resolveEndpoint(value, variable, isAllowed) {
  if (value === undefined || value === '') return ''
  const parts = typeof value === 'string' && /^(https?):\/\/([^/?#@\\\s]+)(\/[^?#\\\s]*)?$/i.exec(value)
  if (parts && parts[0] === value && URL.canParse(value) && isAllowed(new URL(value), parts)) return value
  throw new Error(`${variable} 的網址格式不正確`)
}

export function resolveBackendOrigin(value) {
  return resolveEndpoint(value, BACKEND_ORIGIN_ENV, ({ protocol }, [, , authority, path]) =>
    (!path || path === '/') && (protocol === 'https:' || /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(authority)),
  )
}

export function resolveGasUrl(value) {
  return resolveEndpoint(value, GAS_URL_ENV, ({ protocol }) => protocol === 'https:')
}
