import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import DateField from './DateField.jsx'

it('用文字框顯示日期並保留名稱、提示和設定落點', () => {
  const markup = renderToStaticMarkup(React.createElement(DateField, {
    value: '2026-12-20', onChange() {}, className: '合成欄位', disabled: true,
    'aria-labelledby': 'label', 'aria-describedby': 'hint', 'aria-invalid': true,
    'data-history-field': 'midterm.start', 'data-probe': 'field',
  }))
  expect(markup).toContain('<span class="ppt-date-field ppt-date-field--icon" data-date-field="">')
  const input = markup.match(/<input[^>]+>/)?.[0]
  for (const attribute of ['type="text"', 'role="combobox"', 'aria-haspopup="dialog"',
    'aria-expanded="false"', 'autoComplete="off"', 'aria-labelledby="label"',
    'aria-describedby="hint"', 'aria-invalid="true"', 'data-history-field="midterm.start"',
    'data-probe="field"', 'class="ppt-date-field__input 合成欄位"', 'disabled=""',
    'value="2026/12/20"']) {
    expect(input).toContain(attribute)
  }
  expect(input).not.toMatch(/placeholder=|title=|aria-label=|aria-controls=|data-date-invalid=/)
  expect(markup).toContain('<rect x="4" y="5.5" width="16" height="14.5" rx="2.5"')
  expect(markup).toContain('aria-hidden="true"')
  expect(markup).not.toContain('<button')
})

it('輪次期限維持單一空白文字框及開窗焦點落點', () => {
  const markup = renderToStaticMarkup(React.createElement(DateField, {
    value: '', onChange() {}, icon: false, 'data-correction-date': true,
  }))
  expect(markup).toContain('<span class="ppt-date-field" data-date-field="">')
  expect(markup).toContain('data-correction-date="true"')
  expect(markup).toContain('value=""')
  expect(markup).not.toMatch(/<svg|<button/)
})
