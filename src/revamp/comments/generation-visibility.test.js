import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => vi.unstubAllGlobals())

it('測試建置預設隱藏生成入口，能經測試入口打開並關回', async () => {
  vi.stubGlobal('__PPT_TEST_HOOKS__', true)
  const { showCommentGeneration } = await import('./generation-visibility.js')
  const { create } = await import('../testing/hooks/comment-generation.js')
  const hook = create()

  expect(showCommentGeneration()).toBe(false)
  hook.enable()
  expect(showCommentGeneration()).toBe(true)
  hook.disable()
  expect(showCommentGeneration()).toBe(false)
})

it('正式建置無法打開生成入口', async () => {
  vi.stubGlobal('__PPT_TEST_HOOKS__', false)
  const { showCommentGeneration } = await import('./generation-visibility.js')
  const { create } = await import('../testing/hooks/comment-generation.js')
  const hook = create()

  hook.enable()
  expect(showCommentGeneration()).toBe(false)
  hook.disable()
})
