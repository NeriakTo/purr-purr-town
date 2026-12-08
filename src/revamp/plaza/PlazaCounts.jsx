import LineIcon from './LineIcon.jsx'

// 標題列五格依序顯示各類人數。
const TILES = Object.freeze([
  { key: 'allDone', tone: 'ok', pill: 'mint', label: '都完成' },
  { key: 'hasLate', tone: 'late', pill: 'apricot', label: '有遲交' },
  { key: 'incomplete', tone: 'miss', pill: 'pink', label: '未完成' },
  { key: 'allLeave', tone: 'leave', pill: 'gray', label: '整天請假' },
  { key: 'pending', tone: 'pend', pill: 'sky', label: '待收' },
])

function TileFace({ tone, value, label }) {
  return (
    <>
      <LineIcon name={tone} />
      <span className="ppt-plaza-tile__label">{label}</span>
      <b className="ppt-plaza-tile__number">{value}</b>
    </>
  )
}

export default function PlazaCounts({ counts }) {
  return (
    <div className="ppt-plaza-counts">
      {TILES.map(tile => (
        <span key={tile.key} className={`ppt-plaza-tile ppt-look-pill ppt-look-pill--${tile.pill}`} data-ppt-count={tile.key}>
          <TileFace tone={tile.tone} value={counts[tile.key]} label={tile.label} />
        </span>
      ))}
    </div>
  )
}
