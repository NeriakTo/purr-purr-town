import { useId, useState } from 'react'
import LineIcon from './LineIcon.jsx'
import VillagerCard from './VillagerCard.jsx'

// 收合列（在家自學、轉出與封存）：整列寬的按鈕，左邊「名稱 N 人」，右邊箭頭（收起朝右、展開朝下）；預設收起。
// 展開後卡片放在虛線外框裡。收起時不畫卡片，所以不會載這幾位的頭像。0 人時照樣出現，展開也沒有外框。
export default function Fold({ label, cards, onOpenCard }) {
  const [open, setOpen] = useState(false)
  const regionId = useId()
  const showCards = open && cards.length > 0
  return (
    <>
      <button
        type="button"
        className="ppt-plaza-fold"
        aria-expanded={open ? 'true' : 'false'}
        aria-controls={showCards ? regionId : undefined}
        onClick={() => setOpen(value => !value)}
      >
        <span>{`${label} ${cards.length} 人`}</span>
        <LineIcon name={open ? 'chevD' : 'chevR'} />
      </button>
      {showCards && (
        <div className="ppt-plaza-folded" id={regionId}>
          <div className="ppt-plaza-grid">
            {cards.map(card => <VillagerCard key={card.studentId} card={card} onOpen={onOpenCard} />)}
          </div>
        </div>
      )}
    </>
  )
}
