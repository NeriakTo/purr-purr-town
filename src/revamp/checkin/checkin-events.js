const events = new EventTarget()

export function subscribeCheckinEvents(listener) {
  const receive = event => listener(event.detail)
  events.addEventListener('checkin', receive)
  return () => events.removeEventListener('checkin', receive)
}

export function publishCheckinEvent(detail) {
  events.dispatchEvent(new CustomEvent('checkin', { detail }))
}
