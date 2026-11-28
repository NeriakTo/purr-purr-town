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
