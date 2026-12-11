import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { CorrectionRoundDestination } from './CorrectionRoundForm.jsx'

beforeEach(() => vi.stubGlobal('React', React))
afterEach(() => vi.unstubAllGlobals())

function destination(seat, dueOn = null) {
  return renderToStaticMarkup(React.createElement(CorrectionRoundDestination, {
    title: '合成作業',
    entry: { person: { seat, name: '測試07' }, status: 'required', round: 1, dueOn },
  }))
}

const paragraphs = markup => Array.from(markup.matchAll(/<p>([^<]*)<\/p>/g), match => match[1])

test('輪次落點省略空座號，保留有座號的全形空格與零座號', () => {
  expect(paragraphs(destination(7))).toEqual(['07　測試07｜第 1 輪，要訂正'])
  expect(paragraphs(destination(0))).toEqual(['00　測試07｜第 1 輪，要訂正'])
  for (const seat of [null, undefined]) {
    expect(paragraphs(destination(seat))).toEqual(['測試07｜第 1 輪，要訂正'])
  }
})

test('輪次落點將期限顯示為年月日斜線格式，空期限省略整行', () => {
  expect(paragraphs(destination(null, '2026-12-20')))
    .toEqual(['測試07｜第 1 輪，要訂正', '2026/12/20'])
  expect(paragraphs(destination(null))).toEqual(['測試07｜第 1 輪，要訂正'])
})
