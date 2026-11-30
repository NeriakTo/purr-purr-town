import { useSyncExternalStore } from 'react'
import { pinGate } from './pin-gate.js'

export function usePinState() {
  return useSyncExternalStore(pinGate.subscribe, pinGate.getState, pinGate.getState)
}
