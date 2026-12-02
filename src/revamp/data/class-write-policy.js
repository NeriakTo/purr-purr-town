export const CLASS_STATUS_OPERATION = 'class.set_status'

export const classWriteMessages = {
  CLASS_NOT_CREATED: '這個班沒有建成，不能再記',
  CLASS_ARCHIVED: '這個班已封存，不能再記',
  CLASS_ARCHIVING: '正在封存，暫時不能再記',
  CLASS_STATUS_REFRESH: '班級資料更新中，請稍候',
}

export function classNotCreated(state) {
  return state?.notCreated === true || state?.classCreation?.outcome === 'blocked'
}

function classEvidence(status, rev) {
  if ((status === 'active' || status === 'archived') && Number.isSafeInteger(rev) && rev > 0) {
    return { status, rev }
  }
}

export function confirmedClassStatus(state, row) {
  const candidates = [
    classEvidence(state.classSummary?.status, state.classSummaryRev),
    classEvidence(row?.value?.status, row?.classStatusRev ?? row?.rev),
    classEvidence(state.classStatusConflict?.status, state.classStatusConflict?.rev),
  ].filter(Boolean).sort((left, right) => right.rev - left.rev)
  const latest = candidates[0]
  if (latest && candidates.some(item => item.rev === latest.rev && item.status !== latest.status)) {
    return { conflict: true, rev: latest.rev }
  }
  return latest ?? {}
}

export function classWritePolicy(state, row, operations) {
  const evidence = confirmedClassStatus(state, row)
  const pending = operations.find(operation => operation.type === CLASS_STATUS_OPERATION)
  const statusChangePending = evidence.rev && pending
  const archived = evidence.status === 'archived' || (!evidence.rev && !evidence.conflict &&
    (state.classSummary?.status ?? row?.value?.status) === 'archived')
  const code = classNotCreated(state) ? 'CLASS_NOT_CREATED'
    : archived ? 'CLASS_ARCHIVED'
      : statusChangePending?.payload.status === 'archived' ? 'CLASS_ARCHIVING'
        : statusChangePending || evidence.conflict || state.classStatusReadRequired ? 'CLASS_STATUS_REFRESH' : undefined
  return { ...evidence, archived, pending, readRequired: Boolean(state.classStatusReadRequired) || evidence.conflict === true, code, reason: classWriteMessages[code] }
}
