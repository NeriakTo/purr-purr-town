// 小隊旗（16×16 向量小旗，當過渡）：路徑照設計稿 D-共用.js 第 48 到 57 行，色碼換成樣式變數。
// 旗面用那一隊的旗色（--ppt-flag-<小隊代號小寫>，A 到 F 以外是 --ppt-flag-none）；外框墨色、旗桿深木色、旗頂木色，
// 暗面是墨色 18%、亮線是白 60%。裝飾用，對螢幕閱讀器隱藏（小隊由旁邊的組名承載）。
const FACE = 'M5.5 2.7c2.4-1 4.6.9 8 0v6.3c-3.4.9-5.6-1-8 0z'

export default function SquadFlag({ flag }) {
  return (
    <svg className="ppt-plaza-flag" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d="M4.6 2.4v12.3" stroke="var(--ppt-ink)" strokeWidth="2.8" strokeLinecap="round" />
      <path d="M4.6 2.4v12.3" stroke="var(--ppt-wood-dark)" strokeWidth="1.2" strokeLinecap="round" />
      <path d={FACE} fill={`var(--ppt-flag-${flag})`} />
      <path d="M5.5 6.1c2.4-1 4.6.9 8 0v2.9c-3.4.9-5.6-1-8 0z" fill="var(--ppt-ink)" fillOpacity=".18" />
      <path d="M6.6 4c1.9-.6 3.5.6 5.8.1" fill="none" stroke="var(--ppt-card)" strokeOpacity=".6" strokeWidth="1" strokeLinecap="round" />
      <path d={FACE} fill="none" stroke="var(--ppt-ink)" strokeWidth="1" strokeLinejoin="round" />
      <circle cx="4.6" cy="2.1" r="1.45" fill="var(--ppt-wood)" stroke="var(--ppt-ink)" strokeWidth=".9" />
    </svg>
  )
}
