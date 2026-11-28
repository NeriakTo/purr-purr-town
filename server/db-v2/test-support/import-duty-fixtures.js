import { convertForImport, importDecisions, importSource, importStudent } from './import-fixtures.js'

export const dutyCutover = '2026-11-24'
export const previousDutyDay = '2026-11-23'
export const dutyDecisions = { ...importDecisions, cutoverDate: dutyCutover }
export const dutyMarkers = {
  jobId: '【虛構職務鍵】', title: '【虛構值日職稱】',
  studentId: '【虛構學生鍵】', studentName: '【虛構值日姓名】',
}

export function fixtureJob(fields = {}) {
  return { id: dutyMarkers.jobId, title: dutyMarkers.title, salary: 37, icon: '○', cycle: 'once', category: 'cleaning', ...fields }
}

export function dutySource(date = dutyCutover) {
  const source = importSource([
    importStudent(1, { id: dutyMarkers.studentId, name: dutyMarkers.studentName }), importStudent(2), importStudent(3),
  ])
  const [first, second] = source.data.students
  source.data.settings = {
    jobs: [fixtureJob(), fixtureJob({ id: 'weekly-fixture', cycle: 'weekly' })],
    jobAssignments: { [dutyMarkers.jobId]: [second.id, first.id] },
    dailyDuty: { date, studentIds: [second.id, first.id], paid: false },
    dutyJobId: dutyMarkers.jobId,
  }
  return source
}

export function convertDuty(source) {
  return convertForImport(source, dutyDecisions)
}
