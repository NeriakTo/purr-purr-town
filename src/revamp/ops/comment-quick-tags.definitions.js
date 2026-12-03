import { quickTagsSave, validQuickTags } from '../comments/comment-quick-tags.js'
import { versionCondition } from './comment.definitions.js'
import { InvalidOperationInput } from './validation.js'

export const definitions = [{
  type: quickTagsSave,
  prepare({ subject, tags, expect, ...other }) {
    if (Object.keys(other).length || !validQuickTags(subject, tags)) {
      throw new InvalidOperationInput('tags', '標籤內容無法使用')
    }
    return { payload: { subject, tags }, expect: versionCondition(expect) }
  },
  describeTargets: ({ payload }) => ({ targets: [], subject: payload.subject }),
  project: () => [],
}]
