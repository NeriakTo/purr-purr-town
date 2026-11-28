let open = false
let exits = 0
let exitButton
const listeners = new Set()

function setOpen(value) {
  if (open === value) return
  open = value
  for (const listener of listeners) listener()
}

export const studentModeMount = {
  enter: () => setOpen(true),
  leave: () => setOpen(false),
  isOpen: () => open,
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
