import { expect, it } from 'vitest'
import { markScopedReadError, ScopedReadError } from './scoped-read-error.js'
import ReadErrorBoundary from './ReadErrorBoundary.jsx'

it('標記保留原始拒絕，普通渲染錯誤即使訊息相同也往外層傳', () => {
  const original = new Error('讀不到這台裝置上的資料，請重新整理頁面')
  const marked = markScopedReadError(original)
  expect(marked).toBeInstanceOf(ScopedReadError)
  expect(marked.cause).toBe(original)
  expect(ReadErrorBoundary.getDerivedStateFromError(marked)).toEqual({ failed: true })
  expect(() => ReadErrorBoundary.getDerivedStateFromError(original)).toThrow(original)
  expect(markScopedReadError(null).cause).toBeNull()
})
