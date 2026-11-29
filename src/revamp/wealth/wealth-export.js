import { downloadSpreadsheet } from '../export/spreadsheet.js'
import { PERIOD_LABELS } from './wealth-model.js'

const columns = [
  { title: '名次', width: 12 },
  { title: '座號', width: 8 },
  { title: '姓名', width: 14 },
  { title: '總累計點數', width: 16 },
  { title: '目前餘額', width: 14 },
]
const rankColors = [null, 'FFFFF8E1', 'FFF5F5F5', 'FFFFF3E0', 'FFFFFDE7', 'FFFFFDE7']

// rows 為目前畫面已排序的 { rank, number, name, totalEarned, balance }。
// period 為選中的 { key, start, end }，累計傳 null。新版匯入範圍限於自身目錄，故在新版保留同樣的五欄與排名樣式。
export function exportWealth(rows, className, period, downloadHost) {
  const label = period ? `${PERIOD_LABELS[period.key]}_${period.start}_${period.end}` : PERIOD_LABELS.all
  // eslint-disable-next-line no-control-regex -- 檔名排除控制字元。
  const name = (className || '班級').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
  return downloadSpreadsheet({
    filename: `${name}_${label}_財富榜.xlsx`,
    sheetName: '財富榜',
    title: `🏆 ${name}_${label} 呼嚕嚕財富榜`,
    columns,
    downloadHost,
    rows: rows.map(({ rank, number, name, totalEarned, balance }) => [rank, number, name, totalEarned, balance]),
    rowStyle: index => ({ fillColor: rankColors[rows[index].rank], bold: rows[index].rank <= 3 }),
  })
}
