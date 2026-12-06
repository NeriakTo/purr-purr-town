let enabled = false

export function showCommentGeneration() {
  return typeof __PPT_TEST_HOOKS__ !== 'undefined' && __PPT_TEST_HOOKS__ && enabled
}

export function setCommentGenerationForTest(value) {
  if (typeof __PPT_TEST_HOOKS__ !== 'undefined' && __PPT_TEST_HOOKS__) enabled = value
}
