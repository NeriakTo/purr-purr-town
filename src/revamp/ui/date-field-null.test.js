import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import DateField from './DateField.jsx'
import * as dateText from './date-text.js'

it.each([null, undefined])('日期欄位收到 %s 時，以空字串初始化', value => {
  const shownDate = vi.spyOn(dateText, 'shownDate')
  try {
    const markup = renderToStaticMarkup(React.createElement(DateField, { value, onChange() {} }))
    expect(markup.match(/<input[^>]+>/)?.[0]).toContain('value=""')
    expect(shownDate).toHaveBeenCalledExactlyOnceWith('')
  } finally {
    shownDate.mockRestore()
  }
})
