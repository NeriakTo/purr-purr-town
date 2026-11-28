// 舊站的 C5、E5、G5 琶音與高八度回音，全部排在同一條音訊時間軸。
const NOTES = [
  [523.25, 0, 0.15, 0.05, 2],
  [659.25, 0.15, 0.15, 0.05, 2],
  [783.99, 0.3, 0.15, 0.05, 2],
  [1046.5, 0.6, 0.06, 0.03, 1.5],
  [1318.5, 0.72, 0.06, 0.03, 1.5],
]

export function armChime(context) {
  try {
    const AudioContext = window.AudioContext || window.webkitAudioContext
    if (!AudioContext) return null
    const audio = context ?? new AudioContext()
    if (audio.state === 'suspended') void audio.resume().catch(() => {})
    return audio
  } catch {
    return context
  }
}

export function playChime(audio) {
  // 瀏覽器若封鎖音訊，保留視窗提示，避免稍後獲准時才補響。
  if (audio?.state !== 'running') return
  try {
    const now = audio.currentTime
    for (const [frequency, delay, volume, attack, duration] of NOTES) {
      const oscillator = audio.createOscillator()
      const gain = audio.createGain()
      const start = now + delay
      oscillator.type = 'sine'
      oscillator.frequency.value = frequency
      gain.gain.setValueAtTime(0, start)
      gain.gain.linearRampToValueAtTime(volume, start + attack)
      gain.gain.exponentialRampToValueAtTime(0.001, start + duration)
      oscillator.connect(gain)
      gain.connect(audio.destination)
      oscillator.addEventListener('ended', () => {
        oscillator.disconnect()
        gain.disconnect()
      }, { once: true })
      oscillator.start(start)
      oscillator.stop(start + duration)
    }
  } catch {
    // 音訊能力因瀏覽器而異。
  }
}
