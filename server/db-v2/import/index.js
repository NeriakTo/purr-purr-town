import { importResult, planImport } from './plan.js'
import { writeImport } from './write.js'

export { verifyImportedClass } from './verify.js'

export async function importConvertedClass(client, converted, options) {
  const plan = planImport(converted, options)
  if (plan.errors.length) return importResult(plan, 'rejected')
  return writeImport(client, plan)
}
