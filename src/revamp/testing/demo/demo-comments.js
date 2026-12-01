import { applyReadRowsInTransaction, listConfirmedRowsByEntityInTransaction } from '../../data/confirmed-data.js'
import {
  getClassStateInTransaction, getLocalLoginInTransaction, runStorageTransaction, saveClassStateInTransaction,
} from '../../storage/queue-storage.js'
import { buildDemoLogin, DEMO_SCOPE, studentIdOf } from './demo-class.js'

const semester = '115-1'
const stores = ['localLogin', 'classState', 'confirmedRows']

export function demoCommentRows() {
  const row = (seat, fields, term = semester) => ({
    entity: 'comment', key: { student_id: studentIdOf(seat), semester: term }, rev: 1,
    value: { observation: '', comment: '', motto: '', comment_locked: false, motto_locked: false,
      generation_status: 'idle', ...fields },
  })
  return [
    { entity: 'setting', key: { key: 'currentSemester' }, rev: 1, value: { value: semester } },
    row(1, { observation: '主動協助同學整理共用器材', comment: '測試01 主動分擔班級工作，能將共用器材按類別放回。',
      motto: '互助合作、有始有終' }),
    row(2, { observation: '能向同學說明解題過程', comment: '測試02 能清楚說明解題過程。', comment_locked: true }),
    row(3, { observation: '按時完成小組分工', comment: '測試03 按時完成小組分工。',
      motto: '專注學習、互相扶持', comment_locked: true, motto_locked: true }),
    row(4, { observation: '會主動記下閱讀疑問', suggestion: { request_op_id: 'comments-demo-request',
      comment: '測試04 閱讀時會記下疑問，試著用自己的話說出段落重點。', motto: '閱讀思考、勇於提問' } }),
    row(1, { observation: '會與同學輪流發表想法' }, '114-2'),
  ]
}

export function seedDemoComments(db, now) {
  return runStorageTransaction(db, stores, 'readwrite', async tx => {
    const login = await getLocalLoginInTransaction(tx)
    if (login?.accountId !== DEMO_SCOPE.accountId || login.token !== buildDemoLogin(now).token) return
    const state = await getClassStateInTransaction(tx, DEMO_SCOPE)
    if (state.commentsDemoSeeded) return
    const rows = await listConfirmedRowsByEntityInTransaction(tx, DEMO_SCOPE, 'comment')
    if (rows.length) return
    await applyReadRowsInTransaction(tx, DEMO_SCOPE, demoCommentRows())
    await saveClassStateInTransaction(tx, DEMO_SCOPE, { commentsDemoSeeded: true, readSyncedSeq: state.seenSeq })
  })
}
