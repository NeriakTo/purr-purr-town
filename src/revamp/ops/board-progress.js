// 同一天可以有多筆發薪操作，日期格只需要一個標記。
export function pendingDutyPayDates(operations) {
  const dates = new Set()
  for (const operation of operations) {
    if (operation.type === 'duty.pay') dates.add(operation.payload.date)
  }
  return dates
}
