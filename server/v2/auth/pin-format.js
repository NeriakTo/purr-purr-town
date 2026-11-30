export const PIN_ITERATIONS = 600000
export const PIN_PATTERN = /^[0-9]{4}$/

export function validPinVerifier(value) {
  return typeof value?.salt === 'string' && /^[0-9a-f]{32}$/.test(value.salt) &&
    typeof value.hash === 'string' && /^[0-9a-f]{64}$/.test(value.hash) &&
    value.iterations === PIN_ITERATIONS
}
