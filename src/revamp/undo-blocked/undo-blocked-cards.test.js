import { describe, expect, it } from 'vitest'
import { UNDO_BLOCKED_CARDS, UNDO_BLOCKED_TEXT } from './undo-blocked-cards.js'

// 八張撤不了小框的固定字：照線框 1-8 第 30 到 50 行逐字照抄（含「一、」「二、」與全形標點）。
// 每列是 [代號, 說明句, [[路的代號, 路的字, 按鈕字, 只關小框, 要有可退的交易才顯示], …]]，順序照線框。
const EXPECTED = [
  ['status-changed', null, [['change-status', '一、把狀態改成你想要的', '去改狀態', false, false], ['refund-deduction', '二、只退那筆扣分', '去退扣分', false, true]]],
  ['correction-changed', null, [['return-for-redo', '想回到要訂正：退回重訂', '退回重訂', false, false], ['cancel-and-record-again', '或取消這一輪，再記一輪', '取消再記一輪', false, false]]],
  ['legacy-resolved', '這筆舊紀錄的扣分已經裁決，請直接改狀態', [['change-status', '直接改狀態', '去改狀態', false, false]]],
  ['open-round', null, [['view-rounds', '一、先處理那一輪（取消它，或復原建立它的動作），再復原一次', '看輪次', false, false], ['keep-round', '二、不復原，直接用那一輪', '不復原', true, false]]],
  ['effect-active', null, [['change-status', '一、把狀態改成你想要的', '去改狀態', false, false], ['refund-deduction', '二、只退那筆扣分', '去退扣分', false, true]]],
  ['tx-corrected', null, [['correct-again', '在存摺再更正一次', '再更正一次', false, false], ['leave-as-is', '不處理', '不處理', true, false]]],
  ['tx-reversed', '已經退回的交易不能再更正', [['record-adjustment', '另記一筆加扣分調整', '另記調整', false, false], ['leave-as-is', '不處理', '不處理', true, false]]],
  ['item-changed', null, [['undo-use', '先復原使用，再退貨', '去復原使用', false, false], ['manual-add-back', '或手動加回點數', '手動加回', false, false]]],
]

const asRows = cards => cards.map(card => [
  card.key, card.note,
  card.paths.map(path => [path.pathKey, path.text, path.button, path.closesOnly, path.needsRefund]),
])

describe('八張撤不了小框的固定字', () => {
  it('恰好八張，順序、說明句、路的字、按鈕字和線框逐字相同', () => {
    expect(UNDO_BLOCKED_CARDS).toHaveLength(8)
    expect(asRows(UNDO_BLOCKED_CARDS)).toEqual(EXPECTED)
  })

  it('只關小框的路只有「不復原」「不處理」；要有可退交易才顯示的路只有第 1、5 張的「二、只退那筆扣分」', () => {
    const closesOnly = UNDO_BLOCKED_CARDS.flatMap(card => card.paths.filter(path => path.closesOnly).map(path => `${card.key}:${path.button}`))
    expect(closesOnly).toEqual(['open-round:不復原', 'tx-corrected:不處理', 'tx-reversed:不處理'])
    const refundOnly = UNDO_BLOCKED_CARDS.flatMap(card => card.paths.filter(path => path.needsRefund).map(path => `${card.key}:${path.text}`))
    expect(refundOnly).toEqual(['status-changed:二、只退那筆扣分', 'effect-active:二、只退那筆扣分'])
  })

  it('每張都至少有一條帶到別處的路；同一張裡路的代號不重複', () => {
    for (const card of UNDO_BLOCKED_CARDS) {
      expect(card.paths.some(path => !path.closesOnly), card.key).toBe(true)
      expect(new Set(card.paths.map(path => path.pathKey)).size, card.key).toBe(card.paths.length)
    }
  })

  it('八張共用的字：標題、兩列標籤、「可以走的路」、底部「關掉」', () => {
    expect(UNDO_BLOCKED_TEXT).toEqual({ title: '這一筆撤不了', now: '現在', who: '誰改的', paths: '可以走的路', close: '關掉' })
  })

  it('資料唯讀：清單、每張、每條路與共用字都凍結', () => {
    expect(Object.isFrozen(UNDO_BLOCKED_CARDS)).toBe(true)
    expect(Object.isFrozen(UNDO_BLOCKED_TEXT)).toBe(true)
    for (const card of UNDO_BLOCKED_CARDS) {
      expect(Object.isFrozen(card)).toBe(true)
      expect(Object.isFrozen(card.paths)).toBe(true)
      for (const path of card.paths) expect(Object.isFrozen(path)).toBe(true)
    }
  })
})
