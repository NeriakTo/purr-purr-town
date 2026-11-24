import { buildCreateOperation, buildCreateOperationBatch, buildDescribeTargets, buildProjectors } from './registry.js'

export { buildCreateOperation, buildCreateOperationBatch, buildDescribeTargets, buildProjectors }
export { PROPOSAL_ENTITY } from './schoolwork.definitions.js'
export { productPricePoints, shopOperationProgress } from './shop.definitions.js'

// 每組可以獨立新增定義檔，由 Vite 收集該目錄的定義。
export const definitions = Object.values(import.meta.glob('./*.definitions.js', {
  eager: true,
  import: 'definitions',
})).flat()

export const projectors = buildProjectors(definitions)
export const describeTargets = buildDescribeTargets(definitions)
export const createOperation = buildCreateOperation(definitions)
export const createOperationBatch = buildCreateOperationBatch(definitions)

const createEntry = type => (db, scope, input, options) => createOperation(db, scope, type, input, options)

export async function createClass(db, scope, input, options) {
  const result = await createOperation(db, scope, 'class.create', input, options)
  if (result.kind !== 'created') return result
  const { class_id: classId, student_ids: studentIds } = result.operation.payload
  return { ...result, classId, studentIds }
}

export const createSubmissionStatus = createEntry('submission.set_status')
export const createSubmissionProposal = createEntry('submission.propose')
export const createPointsAdjustment = createEntry('points.adjust')
export const createPurchase = createEntry('shop.purchase')
export const createUseItem = createEntry('inventory.use')
