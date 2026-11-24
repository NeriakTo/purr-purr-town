// 狀態與操作的線條圖示（16×16、線寬 2、顏色跟著字）：設計稿 D-共用.js 第 18 到 38 行那張表，路徑字串逐字照搬。
// 唯一的改動：flag 那一條拿掉 var(--flag) 裡的備用色碼（元件與樣式不得寫色碼）。
// 八種繳交狀態（pend、ok、late、miss、leave、ex、re、prop）與「沒有這份作業」（na）的形狀都在表裡，
// 點收、任務總覽等畫面一律從這裡匯入，不各畫一份。畫法見 LineIcon.jsx。
export const LINE_ICONS = Object.freeze({
  pend: '<circle cx="8" cy="8" r="5.25"/>',
  ok: '<path d="M3.5 8.6l3 3 6-7.2"/>',
  late: '<circle cx="8" cy="8" r="5.75"/><path d="M8 4.6V8l2.6 1.6"/>',
  miss: '<path d="M4.3 4.3l7.4 7.4M11.7 4.3l-7.4 7.4"/>',
  leave: '<path d="M10.6 2.4a5.9 5.9 0 1 0 3.1 9.9A4.8 4.8 0 0 1 10.6 2.4z" fill="currentColor" stroke-width="1.2"/>',
  ex: '<circle cx="8" cy="8" r="5.75"/><path d="M4 12l8-8"/>',
  re: '<path d="M12.6 8.4A4.7 4.7 0 1 1 11 4.6"/><path d="M11.8 1.9v3.3H8.5"/>',
  prop: '<path d="M5.5 6.1a2.6 2.6 0 1 1 3.7 2.3c-.8.4-1.2.9-1.2 1.8v.5"/><circle cx="8" cy="13.1" r="1.1" fill="currentColor" stroke="none"/>',
  na: '<path d="M4 8h8"/>',
  up: '<path d="M8 13V3.8M4.4 7.4L8 3.8l3.6 3.6"/><path d="M4 14h8" stroke-width="1.5"/>',
  warn: '<path d="M8 3v6.6"/><circle cx="8" cy="12.9" r="1.2" fill="currentColor" stroke="none"/>',
  star: '<path d="M8 2.2l1.7 3.6 3.9.5-2.9 2.7.8 3.9L8 11l-3.5 1.9.8-3.9-2.9-2.7 3.9-.5z" stroke-width="1.6"/>',
  gear: '<circle cx="8" cy="8" r="2.1"/><path d="M8 1.6v2.1M8 12.3v2.1M1.6 8h2.1M12.3 8h2.1M3.5 3.5L5 5M11 11l1.5 1.5M3.5 12.5L5 11M11 5l1.5-1.5"/><circle cx="8" cy="8" r="4.6"/>',
  chevR: '<path d="M6.2 3.8L10.4 8l-4.2 4.2"/>',
  chevL: '<path d="M9.8 3.8L5.6 8l4.2 4.2"/>',
  chevD: '<path d="M3.8 6.2L8 10.4l4.2-4.2"/>',
  plus: '<path d="M8 3.2v9.6M3.2 8h9.6"/>',
  burger: '<path d="M3 4.5h10M3 8h10M3 11.5h10"/>',
  flag: '<path d="M4.2 14.5V2"/><path d="M4.8 2.6h8.2l-2.1 3.1 2.1 3.1H4.8z" fill="var(--flag)" stroke-width="1.4"/>',
})
