import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import StudentMode from './StudentMode.jsx'
import { useStudentModeData } from './student-mode-data.js'

vi.mock('./student-mode-data.js', () => ({ useStudentModeData: vi.fn() }))
vi.mock('../avatar/Avatar.jsx', () => ({ default: () => null }))
globalThis.React = React

it.each([
  ['loading', '讀取中'],
  ['error', '讀不到班級資料'],
  ['success', '今天沒有要收的作業'],
])('班級資料為 %s 時主區顯示「%s」', (status, message) => {
  const active = { accountId: '測試老師', classId: '測試班' }
  const data = status === 'success' ? { rows: [], queue: [], policy: {}, state: { readSyncedSeq: 1 } } : null
  useStudentModeData.mockReturnValue({ active, data, status, retry: vi.fn() })

  const html = renderToStaticMarkup(<StudentMode scope={{ ...active, id: '測試點收' }} onExit={vi.fn()} />)
  expect(html).toContain(message)
  expect(html).toContain('>退出</button>')
  expect(html.includes('>再試一次</button>')).toBe(status === 'error')
})
