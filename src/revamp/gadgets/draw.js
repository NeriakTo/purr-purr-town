const DEPARTED = new Set(['transferred', 'archived'])

export function eligibleDrawStudents(rows) {
  return rows?.filter(({ value }) => value !== null && !DEPARTED.has(value.enrollment_status)).map(({ key, value }) => ({
    id: key.student_id,
    name: value.name ?? '',
    avatar: value.avatar ?? null,
  }))
}

export function drawCountWithin(count, total) {
  return Math.max(1, Math.min(count, total))
}

export function drawStudents(students, count, random = Math.random) {
  const pool = [...students]
  const end = Math.min(drawCountWithin(count, pool.length), pool.length)
  for (let index = 0; index < end; index++) {
    const selected = index + Math.floor(random() * (pool.length - index))
    const student = pool[index]
    pool[index] = pool[selected]
    pool[selected] = student
  }
  return pool.slice(0, end)
}
