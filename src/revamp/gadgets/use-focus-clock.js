import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { armChime, playChime } from './chime.js'
import { DEFAULT_DURATION, secondsUntil, watchCountdown } from './clock.js'

export function useFocusClock() {
  const [duration, setDuration] = useState(DEFAULT_DURATION)
  const [remaining, setRemaining] = useState(0)
  const [deadline, setDeadline] = useState(null)
  const [timeUp, setTimeUp] = useState(false)
  const audio = useRef(null)
  const watch = useRef(null)
  const expired = useRef(false)

  useLayoutEffect(() => () => {
    const context = audio.current
    audio.current = null
    if (context && context.state !== 'closed') void context.close?.()?.catch(() => {})
  }, [])

  const dismiss = useCallback(() => setTimeUp(false), [])

  const expire = useCallback(() => {
    if (expired.current) return
    expired.current = true
    setRemaining(0)
    setDeadline(null)
    setTimeUp(true)
    playChime(audio.current)
  }, [])

  useLayoutEffect(() => {
    if (deadline === null) return undefined
    watch.current = watchCountdown(deadline, { onTick: setRemaining, onExpire: expire })
    return () => {
      watch.current?.()
      watch.current = null
    }
  }, [deadline, expire])

  function start(seconds) {
    expired.current = false
    audio.current = armChime(audio.current)
    setDuration(seconds)
    setRemaining(seconds)
    setDeadline(Date.now() + seconds * 1000)
    setTimeUp(false)
  }

  return {
    remaining,
    duration,
    running: deadline !== null,
    timeUp,
    dismiss,
    preset(seconds) {
      start(seconds)
    },
    setTime(seconds) {
      if (seconds <= 0) return
      setDuration(seconds)
      setRemaining(seconds)
      setDeadline(null)
      setTimeUp(false)
    },
    toggle() {
      if (deadline === null) {
        start(remaining || duration)
        return
      }
      const left = secondsUntil(deadline)
      if (left === 0) {
        watch.current?.()
        expire()
      } else {
        setRemaining(left)
        setDeadline(null)
      }
    },
    reset() {
      setDeadline(null)
      setRemaining(0)
      setTimeUp(false)
    },
  }
}
