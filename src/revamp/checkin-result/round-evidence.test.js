import { expect, test } from 'vitest'
import { mergeLocalEvidence, mergeRemoteEvidence } from './round-evidence.js'

const snapshot = rows => ({ round: { roundId: '測試原輪1', rows } })
const original = { phase: 'committed', receipt: { op_id: '測試原筆1' }, deduction: 20 }
const sending = { phase: 'sending' }

test('晚到查詢缺收據仍保留成立，本機仍在途的復原照原狀顯示', () => {
  const local = snapshot([
    { opId: '測試原筆1', original: sending, undo: sending },
    { opId: '測試原筆2', original: sending },
  ])
  const firstRead = snapshot([{ opId: '測試原筆1', original }, { opId: '測試原筆2' }])
  const stale = snapshot([{ opId: '測試原筆1' }, { opId: '測試原筆2' }])
  const known = mergeRemoteEvidence(firstRead, stale)
  expect(mergeLocalEvidence(local, known).round.rows).toMatchObject([
    { opId: '測試原筆1', original, undo: sending },
    { opId: '測試原筆2', original: sending },
  ])
})
