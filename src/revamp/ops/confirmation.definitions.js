import { requireId } from './validation.js'

function prepare({ confirmation_id }) {
  requireId(confirmation_id, 'confirmation_id')
  return { payload: { confirmation_id } }
}

function describeTargets({ payload: { confirmation_id } }) {
  const target = { entity: 'confirmation', key: { confirmation_id } }
  return { targets: [target], subject: target }
}

// 等收據提供確認列及繳交和點數變動。入列時只保留待送狀態。
export const definitions = ['confirmation.confirm', 'confirmation.reject'].map(type => ({
  type, prepare, describeTargets, project: () => [],
}))
