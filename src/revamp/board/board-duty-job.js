const dutyJobKey = 'dutyJobId'

export const dutyJobOperation = 'setting.set'
export const dutyJobPayload = value => ({ key: dutyJobKey, value })
export const dutyJobTarget = (type, payload) =>
  type === dutyJobOperation && payload.key === dutyJobKey ? JSON.stringify([type, dutyJobKey]) : undefined
