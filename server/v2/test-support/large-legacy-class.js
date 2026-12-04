import { fixtureJob } from '../../db-v2/test-support/import-duty-fixtures.js'
import { importSource, importStudent } from '../../db-v2/test-support/import-fixtures.js'
import { fixtureProduct } from '../../db-v2/test-support/import-shop-fixtures.js'

const studentCount = 29
const taskCount = 310
const product = fixtureProduct()

function legacyTransactions(studentIndex) {
  return Array.from({ length: 96 + Number(studentIndex < 4) }, (_, index) => {
    const deduction = index < 39
    return {
      id: `假交易-${studentIndex}-${index}`,
      amount: deduction ? -10 : 20,
      reason: deduction ? '作業遲交' : '【虛構課堂獎勵】',
      date: new Date(Date.UTC(2026, 8, 1 + index, 8)).toISOString(),
    }
  })
}

export function largeLegacyClass() {
  const students = Array.from({ length: studentCount }, (_, index) => {
    const transactions = legacyTransactions(index)
    return importStudent(index + 1, {
      id: `假學生-${index}`,
      name: `【虛構學生 ${index + 1}】`,
      bank: { balance: transactions.reduce((sum, row) => sum + row.amount, 0), transactions },
      inventory: Array.from({ length: 5 + Number(index < 14) }, () => ({ itemId: product.id })),
    })
  })
  const source = importSource(students)
  source.data.logs = Array.from({ length: taskCount }, (_, index) => {
    const id = `假作業-${index}`
    const date = new Date(Date.UTC(2026, 8, 1 + Math.floor(index / 4))).toISOString().slice(0, 10)
    const count = index < 294 ? studentCount : index === 294 ? 14 : 0
    return {
      date,
      tasks: [{ id, title: `【虛構作業 ${index + 1}】`, type: '作業' }],
      status: Object.fromEntries(students.slice(0, count).map((student, number) => [
        student.id, { [id]: index * studentCount + number < 728 ? 'late' : 'on_time' },
      ])),
    }
  })
  const jobs = Array.from({ length: 32 }, (_, index) => fixtureJob({
    id: `假職務-${index}`, title: `【虛構職務 ${index + 1}】`, cycle: 'weekly',
  }))
  source.data.settings = {
    automation: { latePenalty: -10 },
    shop: { products: [product] },
    jobs,
    jobAssignments: Object.fromEntries(jobs.map((job, index) => [
      job.id, students.slice(index % 25, index % 25 + 2 + Number(index < 22)).map(student => student.id),
    ])),
    dutyJobId: jobs[0].id,
    dailyDuty: { date: '2026-11-11', studentIds: [students[0].id], paid: false },
  }
  return source
}
