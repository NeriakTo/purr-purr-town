import { useLayoutEffect, useState } from 'react'
import { Gift } from 'lucide-react'
import { parseAvatarKey } from '../avatar/catalog.js'
import { drawCountWithin, drawStudents } from './draw.js'

const DRAW_MS = 3000
const REEL_MS = 80
const REDUCED_MOTION = '(prefers-reduced-motion: reduce)'

// 法寶在兩種像素比都用同一份 80px 原圖。網址由建置解析，離線仍可開窗與抽籤。
const avatarFiles = import.meta.glob('../avatar/*/*-80.webp', { eager: true, query: '?no-inline', import: 'default' })
const avatarUrls = Object.fromEntries(Object.entries(avatarFiles).map(([path, url]) => [
  path.slice(path.lastIndexOf('/') + 1, path.lastIndexOf('-')), url,
]))

function DrawAvatar({ value }) {
  const key = parseAvatarKey(value)
  const src = key === null ? undefined : avatarUrls[key]
  const [failedSrc, setFailedSrc] = useState(null)

  return (
    <span className="ppt-gadgets__avatar" aria-hidden="true">
      {src && failedSrc !== src && <img src={src} alt="" draggable={false} onError={() => setFailedSrc(src)} />}
    </span>
  )
}

export default function LuckyDraw({ students, announce, focusTab }) {
  const [count, setCount] = useState(1)
  const [round, setRound] = useState(null)
  const [index, setIndex] = useState(0)
  const [winners, setWinners] = useState([])
  const pool = round?.students ?? students
  const maximum = pool?.length ?? 0
  const drawCount = drawCountWithin(count, maximum)
  const canDraw = round === null && maximum > 0
  const empty = students?.length === 0 && round === null

  if (count !== drawCount) setCount(drawCount)

  useLayoutEffect(() => {
    if (!round) return undefined
    const motion = window.matchMedia(REDUCED_MOTION)
    let reel
    function updateMotion() {
      clearInterval(reel)
      if (!motion.matches) reel = setInterval(() => setIndex(value => (value + 1) % round.students.length), REEL_MS)
    }

    updateMotion()
    motion.addEventListener('change', updateMotion)
    const finish = setTimeout(() => {
      const result = drawStudents(round.students, round.count)
      setWinners(result)
      setRound(null)
      setIndex(0)
      announce(`幸運兒，${result.map(student => student.name).join('、')}`)
    }, DRAW_MS)
    return () => {
      clearInterval(reel)
      clearTimeout(finish)
      motion.removeEventListener('change', updateMotion)
    }
  }, [round, announce])

  function start() {
    if (!canDraw) return
    focusTab()
    setWinners([])
    setIndex(0)
    announce('')
    setRound({ students, count: drawCount })
  }

  return (
    <div className="ppt-gadgets__controls">
      <div className="ppt-gadgets__reel" data-won={winners.length > 0}>
        {winners.length > 0 ? (
          <>
            <strong>幸運兒</strong>
            <ul className="ppt-gadgets__winners">
              {winners.map(student => (
                <li key={student.id} data-student-id={student.id}>
                  <DrawAvatar value={student.avatar} />
                  <span>{student.name}</span>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <>
            {pool?.[index] ? <DrawAvatar value={pool[index].avatar} /> : (
              <span className="ppt-gadgets__avatar" aria-hidden="true">
                {empty && <Gift size={40} />}
              </span>
            )}
            <strong>{round ? '抽籤中...' : '等待抽籤'}</strong>
          </>
        )}
      </div>
      <div className="ppt-gadgets__count">
        <label htmlFor="ppt-gadgets-count">抽取人數</label>
        <div className="ppt-gadgets__stepper">
          <button type="button" className="ppt-button" aria-label="少抽一位" disabled={!canDraw} onClick={() => setCount(drawCountWithin(drawCount - 1, maximum))}>−</button>
          <input
            id="ppt-gadgets-count"
            type="number" min="1" max={Math.max(maximum, 1)} value={drawCount} disabled={!canDraw}
            onFocus={event => event.currentTarget.select()}
            onChange={event => {
              const value = parseInt(event.target.value, 10)
              if (value >= 1 && value <= maximum) setCount(value)
            }}
          />
          <button type="button" className="ppt-button" aria-label="多抽一位" disabled={!canDraw} onClick={() => setCount(drawCountWithin(drawCount + 1, maximum))}>＋</button>
        </div>
      </div>
      <div className="ppt-gadgets__actions">
        <button type="button" className="ppt-button ppt-gadgets__primary" onClick={start} disabled={!canDraw}>
          {round ? '抽籤中...' : '開始抽籤'}
        </button>
      </div>
      {empty && <p className="ppt-gadgets__empty">目前沒有可抽籤的村民。</p>}
    </div>
  )
}
