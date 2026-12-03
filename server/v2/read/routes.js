import { readClassSnapshot } from '../db.js'
import { precheckClassAccess } from '../ops/class-access.js'
import { buildClassesResponse, queryOwnedClasses, queryTeacherCommentTags } from './classes.js'
import { buildChangesResponse, loadClassChanges } from './changes.js'
import { loadCheckinRound } from './checkin-round.js'
import { readChangesEnvelope, readCheckinRoundEnvelope, readClassEnvelope, readStateEnvelope } from './envelope.js'
import { buildExportResponse, loadClassExport, recordClassExport } from './export.js'
import { buildStateResponse, loadClassState } from './state.js'

export function registerReadRoutes(app, { pool, config, clock, hooks, authenticateTeacher }) {
  const auth = { onRequest: authenticateTeacher }

  app.post('/api/v2/read/classes', auth, async function readClasses(request) {
    const { id } = request.teacherSession.actor
    const { classes, tags } = await readClassSnapshot(pool, config, async client => ({
      classes: await queryOwnedClasses(client, id),
      tags: await queryTeacherCommentTags(client, id),
    }))
    return buildClassesResponse(clock, classes, tags)
  })

  app.post('/api/v2/read/state', auth, async function readState(request) {
    const envelope = readStateEnvelope(request.body)
    await precheckClassAccess(pool, envelope.classId, request.teacherSession.actor)
    const readTime = clock()
    const state = await loadClassState(pool, config, envelope, readTime, hooks)
    return buildStateResponse(readTime, state)
  })

  app.post('/api/v2/read/changes', auth, async function readChanges(request) {
    const { classId, sinceSeq } = readChangesEnvelope(request.body)
    await precheckClassAccess(pool, classId, request.teacherSession.actor)
    const readTime = clock()
    const changes = await loadClassChanges(pool, config, classId, sinceSeq, readTime, hooks)
    return buildChangesResponse(readTime, changes)
  })

  app.post('/api/v2/read/checkin-round', {
    ...auth,
    onSend(_request, reply, payload, done) {
      reply.header('Cache-Control', 'no-store')
      done(null, payload)
    },
  }, async function readCheckinRound(request) {
    const envelope = readCheckinRoundEnvelope(request.body)
    const readTime = clock().toISOString()
    const round = await loadCheckinRound(pool, config, envelope, request.teacherSession.actor)
    return { v: 1, server_time: readTime, ...round }
  })

  app.post('/api/v2/read/export', auth, async function readExport(request) {
    const { classId } = readClassEnvelope(request.body)
    await precheckClassAccess(pool, classId, request.teacherSession.actor)
    const exportedAt = clock().toISOString()
    const backup = await loadClassExport(pool, config, classId, hooks)
    await recordClassExport(pool, config, classId, exportedAt, hooks)
    return buildExportResponse(classId, exportedAt, backup)
  })
}
