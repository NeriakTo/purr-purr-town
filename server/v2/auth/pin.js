import { PIN_ITERATIONS, validPinVerifier } from './pin-format.js'
import { readQuery } from '../db.js'
import { RequestError } from '../errors.js'

export async function readTeacherPin(query, teacherId) {
  const { rows: [row] } = await query('SELECT salt, hash FROM ppt_teacher_auth.pins WHERE teacher_id = $1', [teacherId])
  return row ? { status: 'set', ...row, iterations: PIN_ITERATIONS } : { status: 'unset' }
}

export function registerPinRoute(app, { pool, clock, authenticateTeacher, verifyLogin }) {
  app.post('/api/v2/auth/pin', { onRequest: authenticateTeacher, bodyLimit: 4096 }, async (request, reply) => {
    const { actor } = request.teacherSession
    const body = request.body
    const checking = body?.verify_password === true
    const allowed = checking ? ['verify_password', 'passcode', 'device_marker'] : ['salt', 'hash', 'iterations', 'passcode', 'device_marker']
    if ((!checking && !validPinVerifier(body)) ||
        Object.keys(body).some(key => !allowed.includes(key)) ||
        (body.passcode !== undefined && typeof body.passcode !== 'string')) {
      throw new RequestError('BAD_ENVELOPE')
    }
    const teacherResult = await readQuery(pool, `
      SELECT id, name, passcode_hash, TRUNC(EXTRACT(EPOCH FROM created_at) * 1000000)::text AS created_at
      FROM public.teachers WHERE id = $1
    `, [actor.id])
    const teacher = teacherResult.rows[0]
    if (!teacher) throw new RequestError('AUTH_REQUIRED')

    const { salt, hash, iterations, passcode, device_marker: marker } = body
    const credentials = { teacher, name: teacher.name, passcode, marker }
    if (checking) return verifyLogin(request, reply, credentials, () => ({ verified: true }))
    const values = [teacher.id, salt, hash]
    const inserted = await readQuery(pool, `
      INSERT INTO ppt_teacher_auth.pins (teacher_id, salt, hash)
      VALUES ($1, $2, $3) ON CONFLICT (teacher_id) DO NOTHING
    `, values)
    // 原子新增只允許第一次設定。若另一個請求已設定，接下來必須走密碼比對。
    if (!inserted.rowCount) {
      await verifyLogin(request, reply, credentials,
        () => readQuery(pool, 'UPDATE ppt_teacher_auth.pins SET salt = $2, hash = $3 WHERE teacher_id = $1', values))
    }
    return { server_time: clock().toISOString(), pin: { status: 'set', salt, hash, iterations } }
  })
}
