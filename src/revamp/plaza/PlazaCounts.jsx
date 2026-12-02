import LineIcon from './LineIcon.jsx'

// 標題列五格依序顯示各類人數。
const TILES = Object.freeze([
  { key: 'allDone', tone: 'ok', label: '都完成' },
  { key: 'hasLate', tone: 'late', label: '有遲交' },
  { key: 'incomplete', tone: 'miss', label: '未完成' },
  { key: 'allLeave', tone: 'leave', label: '整天請假' },
  { key: 'pending', tone: 'pend', label: '待收' },
])

function TileFace({ tone, value, label }) {
  return (
    <>
      <span className="ppt-plaza-tile__number"><LineIcon name={tone} />{value}</span>
      <span className="ppt-plaza-tile__label">{label}</span>
    </>
  )
}

export default function PlazaCounts({ counts }) {
  return (
    <div className="ppt-plaza-counts">
      {TILES.map(tile => (
        <span key={tile.key} className={`ppt-plaza-tile ppt-plaza-tile--${tile.tone}`} data-ppt-count={tile.key}>
          <TileFace tone={tile.tone} value={counts[tile.key]} label={tile.label} />
        </span>
      ))}
    </div>
  )
}
