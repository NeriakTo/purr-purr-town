import WorkPage from '../../work/WorkPage.jsx'

// 工作畫面的內容（頁首以下）：畫在頁面區的掛載點裡，骨架在 work/WorkPage.jsx。
// 三欄裡的內容由各欄的包接在 work/slots/ 的四個掛載點上，這個檔不用再改。
export default function WorkSlot() {
  return <WorkPage />
}
