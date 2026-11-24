import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { dialogStack } from '../app/dialog-stack.js'
import { NestedButton } from '../nested/NestedActions.jsx'
import { openUndoBlocked } from './open-undo-blocked.js'
import { UNDO_BLOCKED_CARDS } from './undo-blocked-cards.js'

// 撤不了小框：經巢狀確認小框開；內容由上到下是小字、「現在」「誰改的」、「可以走的路」、說明句、各條路、「關掉」。
// 兩個開關（who 沒有資料、沒有可退的交易）、按鈕接到哪裡、參數檢查。外觀與真的按鍵由 e2e/undo-blocked.spec.js 驗。
globalThis.React = React

afterEach(() => {
  while (dialogStack.closeTop()) { /* 清空這個測試開的視窗 */ }
  dialogStack.takePendingFocus()
})

const FIXTURE = Object.freeze({ subject: '測試09｜數學習作 p.12｜原本記缺交', now: '補交', who: '另一台裝置，11/15 10:42' })

function openCard(card, options = {}) {
  const onPath = vi.fn()
  const id = openUndoBlocked({ card, ...FIXTURE, onPath, returnFocus: null, ...options })
  return { id, entry: dialogStack.getStack().find(item => item.id === id), onPath }
}

// 畫出內容，依序取出直接帶字的元素：「標籤:字」。
function blocks(entry) {
  const html = renderToStaticMarkup(entry.content)
  return [...html.matchAll(/<(p|dt|dd|h3|span|button)\b[^>]*>([^<]+)</g)].map(match => `${match[1]}:${match[2]}`)
}

const pathBlocks = card => card.paths.flatMap(path => [`span:${path.text}`, `button:${path.button}`])

// 不畫畫面，直接走一次內容的元件樹，取出每顆按鈕（字與 onClick）。
function buttonsOf(entry, close) {
  const body = entry.content.props.render({ close })
  const found = []
  const walk = node => {
    if (Array.isArray(node)) return node.forEach(walk)
    if (!node || typeof node !== 'object') return undefined
    if (node.type === NestedButton) found.push({ label: node.props.children, onClick: node.props.onClick })
    return walk(node.props?.children)
  }
  walk(body.type(body.props))
  return found
}

describe('openUndoBlocked 畫出的內容', () => {
  it('經巢狀確認小框開，標題是「這一筆撤不了」，回傳視窗編號', () => {
    const opener = { focus() {} }
    const { id, entry } = openCard('status-changed', { returnFocus: opener })
    expect(entry).toMatchObject({ id, title: '這一筆撤不了', variant: 'compact', closeOnEsc: true, returnFocus: opener })
  })

  it('第 1 張：小字、現在、誰改的、可以走的路、兩條路、關掉，依序', () => {
    const { entry } = openCard('status-changed')
    expect(blocks(entry)).toEqual([
      'p:測試09｜數學習作 p.12｜原本記缺交', 'dt:現在', 'dd:補交', 'dt:誰改的', 'dd:另一台裝置，11/15 10:42', 'h3:可以走的路',
      'span:一、把狀態改成你想要的', 'button:去改狀態', 'span:二、只退那筆扣分', 'button:去退扣分', 'button:關掉',
    ])
    const html = renderToStaticMarkup(entry.content)
    expect(html).toMatch(/^<p class="ppt-undo-blocked__subject">[^<]+<\/p><dl class="ppt-undo-blocked__facts">/)
    expect(html).toContain('<h3 class="ppt-undo-blocked__heading">可以走的路</h3><ul class="ppt-undo-blocked__paths"><li class="ppt-undo-blocked__path"><span class="ppt-undo-blocked__path-text">')
    expect(html).toMatch(/<\/ul><div class="ppt-nested-actions"><button type="button" class="ppt-button">關掉<\/button><\/div>$/)
  })

  it('八張都照同一個順序；第 3 張與第 6 之二張在「可以走的路」下面多一句說明', () => {
    for (const card of UNDO_BLOCKED_CARDS) {
      const { entry } = openCard(card.key)
      const note = card.note ? [`p:${card.note}`] : []
      expect(blocks(entry), card.key).toEqual([
        `p:${FIXTURE.subject}`, 'dt:現在', `dd:${FIXTURE.now}`, 'dt:誰改的', `dd:${FIXTURE.who}`, 'h3:可以走的路',
        ...note, ...pathBlocks(card), 'button:關掉',
      ])
    }
    expect(UNDO_BLOCKED_CARDS.filter(card => card.note).map(card => card.key)).toEqual(['legacy-resolved', 'tx-reversed'])
  })
})

describe('兩個開關', () => {
  it('who 給 null、空字串或不給時，「誰改的」整列不畫，「現在」照常', () => {
    for (const who of [null, '', undefined]) {
      const { entry } = openCard('tx-corrected', { who })
      const shown = blocks(entry)
      expect(shown.slice(0, 4), String(who)).toEqual([`p:${FIXTURE.subject}`, 'dt:現在', `dd:${FIXTURE.now}`, 'h3:可以走的路'])
      expect(renderToStaticMarkup(entry.content)).not.toContain('誰改的')
    }
  })

  it('canRefund 給 false：第 1、5 張只剩「一、把狀態改成你想要的」一條，其他六張不受影響', () => {
    for (const card of UNDO_BLOCKED_CARDS) {
      const { entry } = openCard(card.key, { canRefund: false })
      const kept = card.key === 'status-changed' || card.key === 'effect-active' ? card.paths.slice(0, 1) : card.paths
      expect(blocks(entry).filter(block => block.startsWith('span:')), card.key).toEqual(kept.map(path => `span:${path.text}`))
      expect(blocks(entry).filter(block => block.startsWith('button:')), card.key)
        .toEqual([...kept.map(path => `button:${path.button}`), 'button:關掉'])
    }
  })
})

describe('按鈕接到哪裡', () => {
  it('帶到別處的路呼叫 onPath(路的代號, { close })、小框不自己關；「不復原」「不處理」「關掉」只關小框', () => {
    for (const card of UNDO_BLOCKED_CARDS) {
      const { entry, onPath } = openCard(card.key)
      const close = vi.fn()
      const buttons = buttonsOf(entry, close)
      expect(buttons.map(button => button.label), card.key).toEqual([...card.paths.map(path => path.button), '關掉'])
      for (const [index, path] of card.paths.entries()) {
        onPath.mockClear()
        close.mockClear()
        buttons[index].onClick()
        if (path.closesOnly) {
          expect(onPath, `${card.key}:${path.button}`).not.toHaveBeenCalled()
          expect(close, `${card.key}:${path.button}`).toHaveBeenCalledTimes(1)
        } else {
          expect(onPath.mock.calls, `${card.key}:${path.button}`).toEqual([[path.pathKey, { close }]])
          expect(onPath.mock.calls[0][1].close).toBe(close)
          expect(close, `${card.key}:${path.button}`).not.toHaveBeenCalled()
        }
      }
      onPath.mockClear()
      close.mockClear()
      buttons.at(-1).onClick()
      expect(onPath).not.toHaveBeenCalled()
      expect(close).toHaveBeenCalledTimes(1)
    }
  })
})

describe('參數檢查（丟 TypeError，不開任何視窗）', () => {
  const cases = [
    ['不認得的代號', { card: 'unknown' }],
    ['沒給代號', { card: undefined }],
    ['小字是空字串', { subject: '' }],
    ['小字不是字串', { subject: 12 }],
    ['「現在」是空字串', { now: '' }],
    ['「現在」沒給', { now: undefined }],
    ['「誰改的」不是字串', { who: 12 }],
    ['canRefund 不是布林', { canRefund: 'false' }],
    ['有帶到別處的路卻沒給 onPath', { onPath: undefined }],
    ['第 1 張只剩一條路時也要 onPath', { canRefund: false, onPath: undefined }],
    ['onPath 不是函式', { onPath: 'record' }],
  ]
  for (const [label, override] of cases) {
    it(label, () => {
      const options = { card: 'status-changed', ...FIXTURE, onPath: () => {}, returnFocus: null, ...override }
      expect(() => openUndoBlocked(options)).toThrow(TypeError)
      expect(dialogStack.getStack()).toEqual([])
    })
  }

  it('每一張都有帶到別處的路，所以八張沒給 onPath 都丟錯', () => {
    for (const card of UNDO_BLOCKED_CARDS) {
      expect(() => openUndoBlocked({ card: card.key, ...FIXTURE, returnFocus: null }), card.key).toThrow(TypeError)
    }
    expect(() => openUndoBlocked()).toThrow(TypeError)
    expect(dialogStack.getStack()).toEqual([])
  })
})
