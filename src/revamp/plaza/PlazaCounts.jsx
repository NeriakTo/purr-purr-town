import LineIcon from './LineIcon.jsx'

// 標題列六格（都是人數，只有「待確認」數的是筆數）：兩行小方塊，上行線條圖示加數字、下行名稱。
// 前五格不能拿到焦點；「待確認」是按鈕，開待確認視窗。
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

export default function PlazaCounts({ counts, onOpenToConfirm }) {
  return (
    <div className="ppt-plaza-counts">
      {TILES.map(tile => (
        <span key={tile.key} className={`ppt-plaza-tile ppt-plaza-tile--${tile.tone}`} data-ppt-count={tile.key}>
          <TileFace tone={tile.tone} value={counts[tile.key]} label={tile.label} />
        </span>
      ))}
      <button
        type="button"
        className="ppt-plaza-tile ppt-plaza-tile--prop"
        data-ppt-count="toConfirm"
        title="開待確認視窗"
        onClick={event => onOpenToConfirm(event.currentTarget)}
      >
        <TileFace tone="prop" value={counts.toConfirm} label="待確認" />
      </button>
    </div>
  )
}
