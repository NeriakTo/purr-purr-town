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

it('打開後換成正式建置，讀取端仍回關閉', async () => {
  vi.stubGlobal('__PPT_TEST_HOOKS__', true)
  const { showCommentGeneration } = await import('./generation-visibility.js')
  const { create } = await import('../testing/hooks/comment-generation.js')
  const hook = create()
  hook.enable()

  vi.stubGlobal('__PPT_TEST_HOOKS__', false)
  expect(showCommentGeneration()).toBe(false)
  vi.stubGlobal('__PPT_TEST_HOOKS__', true)
  hook.disable()
})

it('正式建置寫不進開關，換回測試建置仍是關閉', async () => {
  vi.stubGlobal('__PPT_TEST_HOOKS__', false)
  const { showCommentGeneration } = await import('./generation-visibility.js')
  const { create } = await import('../testing/hooks/comment-generation.js')
  create().enable()

  vi.stubGlobal('__PPT_TEST_HOOKS__', true)
  expect(showCommentGeneration()).toBe(false)
})

it('沒有定義測試旗標時回關閉且不拋錯', async () => {
  const { showCommentGeneration, setCommentGenerationForTest } = await import('./generation-visibility.js')

  expect(() => setCommentGenerationForTest(true)).not.toThrow()
  expect(showCommentGeneration()).toBe(false)
})
