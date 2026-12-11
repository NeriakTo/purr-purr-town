import { formatJournalDate } from '../journal/calendar-model.js'
import { signed, studentLabel } from './agent-history-model.js'

const shortDate = day => (day.getUTCMonth() + 1) + '/' + day.getUTCDate()

function calendarDate(value) {
  const day = new Date(value + 'T00:00:00Z')
  return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === value ? formatJournalDate(value) : ''
}

function periodLabel(period) {
  if (period === 'once') return '一次性'
  if (/^\d{4}-\d{2}-\d{2}$/.test(period)) return calendarDate(period)
  if (/^\d{2,3}-[12]$/.test(period)) return period
  const month = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(period)
  if (month) return month[1] + ' 年 ' + Number(month[2]) + ' 月'
  const week = /^(\d{4})-W(0[1-9]|[1-4]\d|5[0-3])$/.exec(period)
  if (!week) return ''
  const first = new Date(week[1] + '-01-04T00:00:00Z')
  first.setUTCDate(first.getUTCDate() - (first.getUTCDay() + 6) % 7 + (Number(week[2]) - 1) * 7)
  const thursday = new Date(first)
  thursday.setUTCDate(first.getUTCDate() + 3)
  if (thursday.getUTCFullYear() !== Number(week[1])) return ''
  const last = new Date(first)
  last.setUTCDate(first.getUTCDate() + 6)
  return shortDate(first) + '～' + shortDate(last)
}

export default function AgentPayrollDetails({ member, currencyNames }) {
  const duty = member.type === 'duty.pay'
  const count = member.students?.length ?? 0
  const paid = member.paid ?? []
  const total = paid.reduce((sum, row) => sum + row.amount, 0)
  const groups = new Map()
  for (const { job, period, date, amount, student } of paid) {
    const key = JSON.stringify([job?.id, duty ? date : period, amount])
    const title = duty ? [calendarDate(date)] : [job?.title || '職務', periodLabel(period)]
    const group = groups.get(key) ?? { title: [...title, '每人 ' + signed(amount)].filter(Boolean).join(' · '), names: [] }
    group.names.push(studentLabel(student))
    groups.set(key, group)
  }
  const { already_paid: already, legacy_period: legacy, duty_job: dutyJob } = member.skipped_counts ?? {}
  return <div className="ppt-agent-history__payroll">
    <p><strong>{count ? '這次發給 ' + count + ' 人，共 ' + signed(total) + ' ' + currencyNames.point : '這次沒有發放'}</strong></p>
    {[...groups].map(([key, { title, names }]) => <p key={key}>{title}：{names.join('、')}</p>)}
    {duty ? <>
      {already > 0 && <p>{already} 人已領過</p>}
      {legacy > 0 && <p>{legacy} 人待確認</p>}
    </> : (already > 0 || legacy > 0 || dutyJob > 0) && <>
      <h4>這次不發的</h4>
      {already > 0 && <p>已發過：{already} 人次</p>}
      {legacy > 0 && <p>跨切換日：{legacy} 項職務</p>}
      {dutyJob > 0 && <p>值日職務：從布告欄發</p>}
    </>}
  </div>
}
