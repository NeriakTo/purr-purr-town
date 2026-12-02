let activeMode = null
let exits = 0
let exitButton
const listeners = new Set()

function setOpen(value) {
  if (activeMode === value) return
  activeMode = value
  for (const listener of listeners) listener()
}

export const studentModeMount = {
  enter: mode => setOpen(mode),
  leave: () => setOpen(null),
  mode: () => activeMode,
  subscribe(listener) {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
  onExit(button) {
    exits++
    exitButton = button
  },
  exitCalls: () => ({ count: exits, hasFocus: exitButton?.matches(':focus') ?? false }),
}
