function issue(code, path, value = null) {
  return { code, path, value }
}

function mapGroup(row, notices) {
  const { class_id, group_key, raw, source_path: path } = row
  if (group_key === 'unassigned') {
    notices.push(issue('GROUP_UNASSIGNED_SKIPPED', path, group_key))
    return null
  }
  let name = raw
  if (typeof name !== 'string' || !name.trim()) {
    name = group_key + ' 小隊'
    notices.push(issue('GROUP_NAME_DEFAULTED', path, raw))
  }
  if ([...group_key].length > 50) notices.push(issue('GROUP_KEY_TOO_LONG', path, group_key))
  if ([...name].length > 100) notices.push(issue('GROUP_NAME_TOO_LONG', path, name))
  return { class_id, group_key, name, leader_student_id: null, rev: 1, last_op_id: null }
}

export function mapGroups(rows, notices) {
  return rows.map(row => mapGroup(row, notices)).filter(row => row !== null)
}

function mapAnnouncement(row, errors, notices) {
  const { class_id, id, raw, source_path: path } = row
  const { text, color = null, rotate: rotation = null } = raw
  if (typeof text !== 'string') {
    errors.push(issue('INVALID_ANNOUNCEMENT_TEXT', path + '/text', text))
  } else if (!text.length) {
    notices.push(issue('ANNOUNCEMENT_TEXT_EMPTY', path + '/text', text))
  } else if ([...text].length > 500) {
    notices.push(issue('ANNOUNCEMENT_TEXT_TOO_LONG', path + '/text', text))
  }
  if (color !== null && typeof color !== 'string') {
    errors.push(issue('INVALID_ANNOUNCEMENT_COLOR', path + '/color', color))
  } else if (color !== null && [...color].length > 30) {
    notices.push(issue('ANNOUNCEMENT_COLOR_TOO_LONG', path + '/color', color))
  }
  if (rotation !== null && !Number.isFinite(rotation)) {
    errors.push(issue('INVALID_ANNOUNCEMENT_ROTATION', path + '/rotate', rotation))
  } else if (rotation < -360 || rotation > 360) {
    notices.push(issue('ANNOUNCEMENT_ROTATION_OUT_OF_RANGE', path + '/rotate', rotation))
  }
  return { class_id, announcement_id: id, text, color, rotation, removed: false, rev: 1, last_op_id: null }
}

export function mapAnnouncements(rows, errors, notices) {
  return rows.map(row => mapAnnouncement(row, errors, notices))
}

function isSeatingDimension(value) {
  return Number.isInteger(value) && value >= 1 && value <= 50
}

function mapSeatedStudents(rows, errors) {
  const seen = new Set()
  for (const { student_id, source_path, raw } of rows) {
    if (seen.has(student_id)) errors.push(issue('DUPLICATE_SEATED_STUDENT', source_path, raw))
    seen.add(student_id)
  }
  return Object.fromEntries(rows.map(row => [row.coordinate, row.student_id]))
}

export function mapSeating(classId, settings, seatRows, errors) {
  const chart = settings.find(row => row.key === 'seatingChart')
  const base = { class_id: classId, rev: 1, last_op_id: null }
  if (!chart) {
    return { ...base, rows: 6, cols: 8, view: 'teacher', seats: {}, objects: {}, custom_objects: [] }
  }

  const { raw, source_path: path } = chart
  const { rows, cols } = raw
  const view = raw.perspective ?? 'teacher'
  const objects = raw.objects ?? {}
  if (!isSeatingDimension(rows)) errors.push(issue('INVALID_SEATING_ROWS', path + '/rows', rows))
  if (!isSeatingDimension(cols)) errors.push(issue('INVALID_SEATING_COLS', path + '/cols', cols))
  if (typeof view !== 'string' || !view.length || [...view].length > 20) {
    errors.push(issue('INVALID_SEATING_VIEW', path + '/perspective', view))
  }
  if (typeof objects !== 'object' || Array.isArray(objects)) {
    errors.push(issue('INVALID_SEATING_OBJECTS', path + '/objects', objects))
  }
  return {
    ...base, rows, cols, view, objects, custom_objects: raw.customObjects ?? [],
    seats: mapSeatedStudents(seatRows, errors),
  }
}

function commentText(value, path, code, limit, errors, notices) {
  if (value == null) return ''
  if (typeof value !== 'string') {
    errors.push(issue('INVALID_' + code, path, value))
  } else if ([...value].length > limit) {
    notices.push(issue(code + '_TOO_LONG', path, value))
  }
  return value
}

function nonemptyText(value) {
  return typeof value === 'string' && value.length ? value : null
}

function mapComment(row, errors, notices) {
  const { class_id, student_id, semester, locked_comment, locked_motto, raw, source_path: path } = row
  if (!/^[0-9]{2,3}-[12]$/.test(semester)) {
    errors.push(issue('INVALID_COMMENT_SEMESTER', path, semester))
  }
  if (raw.status === 'generating') {
    notices.push(issue('COMMENT_GENERATION_RESET', path + '/status', raw.status))
  }
  const failed = raw.status === 'error'
  return {
    class_id, student_id, semester, locked_comment, locked_motto,
    observation: commentText(raw.rawComment, path + '/rawComment', 'COMMENT_OBSERVATION', 5000, errors, notices),
    comment: commentText(raw.polishedComment, path + '/polishedComment', 'COMMENT_TEXT', 2000, errors, notices),
    motto: commentText(raw.motto, path + '/motto', 'COMMENT_MOTTO', 200, errors, notices),
    generation_status: failed ? 'failed' : 'idle',
    generation_error: failed ? nonemptyText(raw.errorMessage) : null,
    analysis: nonemptyText(raw.analysis),
    model: nonemptyText(raw.modelUsed),
    suggestion: null,
    rev: 1,
    last_op_id: null,
  }
}

export function mapComments(rows, errors, notices) {
  return rows.map(row => mapComment(row, errors, notices))
}
