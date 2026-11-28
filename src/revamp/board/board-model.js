export function buildBoard(rows, date) {
  const students = []
  const jobs = []
  const notes = []
  let jobId = null
  let roster = []
  for (const { entity, key, value } of rows) {
    if (entity === 'student' && ['enrolled', 'home_study'].includes(value.enrollment_status)) {
      students.push({ id: key.student_id, seat: value.seat_number, name: value.name })
    }
    if (entity === 'job' && !value.disabled) {
      jobs.push({ id: key.job_id, title: value.title, salary: value.salary })
    }
    if (entity === 'setting' && key.key === 'dutyJobId') jobId = value.value
    if (entity === 'duty' && key.date === date) roster = value.student_ids
    if (entity === 'announcement' && !value.removed) {
      notes.push({
        id: key.announcement_id,
        text: value.text,
        color: Number.isInteger(value.color) && value.color >= 0 && value.color < 6 ? value.color : 0,
        rotation: Number.isFinite(value.rotation) ? Math.min(2, Math.max(-2, value.rotation)) : 0,
      })
    }
  }
  return { students, jobs, jobId: jobs.some(job => job.id === jobId) ? jobId : null, roster, notes }
}

export function validSeat(seat) {
  return Number.isSafeInteger(seat) && seat > 0
}

export function parseSeats(text, students) {
  const seats = text.split(/[\s,，、]+/).filter(Boolean)
  if (seats.length === 0) return null
  const ids = new Map(students.filter(student => validSeat(student.seat)).map(student => [student.seat, student.id]))
  const selected = seats.map(seat => /^\d+$/.test(seat) ? ids.get(Number(seat)) : undefined)
  return selected.includes(undefined) ? null : [...new Set(selected)]
}

export function payState(roster, paid, pending) {
  if (pending) return { kind: 'pending' }
  if (!roster.length || !roster.every(id => Object.hasOwn(paid, id) && Number.isFinite(paid[id]))) return { kind: 'unpaid' }
  const amount = paid[roster[0]]
  return roster.every(id => paid[id] === amount) ? { kind: 'paid', amount } : { kind: 'paid' }
}
