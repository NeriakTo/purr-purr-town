import { randomUUID } from 'node:crypto'
import { convert } from '../../migration/convert.js'

export const importOptions = { teacherId: 'teacher-fixture', classStatus: 'active' }
export const importDecisions = {
  cutoverDate: '2026-11-15',
  openingAdjustment: true,
  semesterRule: 'month',
  orphanTaskStatus: 'snapshot_only',
}

export function importSource(students = []) {
  const classId = randomUUID()
  return {
    classId,
    className: '【虛構北班】',
    data: {
      classId,
      className: '【虛構北班】',
      teacher: '【虛構老師】',
      students,
      logs: [],
      settings: {},
    },
  }
}

export function convertForImport(source = importSource(), decisions = importDecisions) {
  return convert(source, { decisions })
}

export function importStudent(number, fields = {}) {
  return { id: randomUUID(), name: '【虛構學生】', number, ...fields }
}
