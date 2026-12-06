import { setCommentGenerationForTest } from '../../comments/generation-visibility.js'

export const name = 'commentGeneration'

export function create() {
  return Object.freeze({
    enable: () => setCommentGenerationForTest(true),
    disable: () => setCommentGenerationForTest(false),
  })
}
