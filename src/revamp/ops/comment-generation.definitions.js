import { describeComment, prepareComment, projectComment } from './comment.definitions.js'

export const definitions = [{
  type: 'comment.request_generation',
  requiresConnection: true,
  prepare: input => prepareComment(input, []),
  describeTargets: describeComment,
  project: operation => projectComment(operation, { generation_status: 'generating' }),
}]
