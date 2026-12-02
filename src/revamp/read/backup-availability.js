import { isBackupOverdue } from './read-sync.js'

export function waitsForClassConfirmation(state) {
  return state.notCreated || (state.classCreation && !state.classCreation.listed)
}

export function canExportClass(state) {
  return state.listedOnServer === true && !state.accessDenied && !waitsForClassConfirmation(state)
}

export function showBackupReminder(state) {
  if (!state || !canExportClass(state)) return false
  const { classesServerTime, last_export_at } = state
  if (typeof classesServerTime !== 'string') return false
  const reference = Date.parse(classesServerTime)
  return Number.isFinite(reference) &&
    (last_export_at === null || (typeof last_export_at === 'string' && Number.isFinite(Date.parse(last_export_at)))) &&
    isBackupOverdue(last_export_at, reference)
}
