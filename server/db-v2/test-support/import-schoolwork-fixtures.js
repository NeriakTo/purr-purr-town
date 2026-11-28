import { importSource, importStudent } from './import-fixtures.js'

export const schoolworkMarkers = {
  title: '【虛構作業標記】',
  student: '【虛構學生舊鍵】',
  snapshot: '【虛構快照標記】',
  deletedTask: '【虛構已刪作業舊鍵】',
  task: '【虛構一般作業舊鍵】',
  correction: '【虛構訂正作業舊鍵】',
}

export function schoolworkSource() {
  const source = importSource([
    importStudent(1, { id: schoolworkMarkers.student }),
    importStudent(2, { id: '【虛構待收學生舊鍵】' }),
    importStudent(3, { id: '【虛構缺席容器學生舊鍵】' }),
  ])
  const [explicit, pending] = source.data.students
  source.data.teacher = schoolworkMarkers.snapshot
  source.data.logs = [{
    date: '2026-08-03',
    tasks: [
      { id: schoolworkMarkers.task, title: schoolworkMarkers.title, type: '作業', createdAt: '2026-07-31T16:30:00Z' },
      {
        id: schoolworkMarkers.correction, title: '【虛構舊訂正】', type: '訂正',
        createdAt: '2026-01-31T16:30:00Z', dueDate: '2026-02-04T18:00:00Z',
      },
    ],
    status: {
      [explicit.id]: { [schoolworkMarkers.task]: true, [schoolworkMarkers.correction]: 'leave', [schoolworkMarkers.deletedTask]: 'missing' },
      [pending.id]: {},
    },
  }]
  return source
}
