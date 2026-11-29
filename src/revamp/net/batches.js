import { encodeRelayRequest } from './relay-envelope.js'

const SUBMIT_PATH = '/api/v2/ops'
const MAX_OPERATIONS = 50
const MAX_REQUEST_BYTES = 512 * 1024
const MAX_PAYLOAD_BYTES = 63 * 1024
const SIZE_ESTIMATE_TOKEN = '0'.repeat(64)
// 預留通行碼更新或轉送封套固定欄位成長所需的空間。
const CHECKIN_REQUEST_HEADROOM = 64 * 1024
const encoder = new TextEncoder()
const utf8Size = text => encoder.encode(text).length

function fits(batch, directBytes, gasBytes, limit = MAX_REQUEST_BYTES) {
  const commaBytes = Number(batch.ops.length > 0)
  return batch.directBytes + commaBytes + directBytes <= limit &&
    batch.gasBytes + commaBytes + gasBytes <= limit
}

function serializeOperation({ op_id, type, payload, expect, client_time, client_seq }) {
  const text = JSON.stringify({ op_id, type, payload, expect, client_time, client_seq })
  return { text, directBytes: utf8Size(text), gasBytes: utf8Size(JSON.stringify(text)) - 2 }
}

function startBatch({ classId, v, batchId, checkinRound, relayPass, passExtraBytes = 0 }) {
  const emptyBody = JSON.stringify({
    v, class_id: classId, batch_id: batchId,
    ...(checkinRound ? { checkin_round: checkinRound } : {}),
    ops: [],
  })
  const wrapped = encodeRelayRequest({ path: SUBMIT_PATH, token: SIZE_ESTIMATE_TOKEN, relayPass, bodyText: emptyBody })
  return {
    v, batchId, checkinRound, prefix: emptyBody.slice(0, -2), ops: [],
    directBytes: utf8Size(emptyBody), gasBytes: utf8Size(wrapped) + passExtraBytes,
  }
}

export function fitsCheckinRound({ classId, operations, checkinRound, relayPass }) {
  const first = operations[0]
  const batch = startBatch({ classId, v: first.v, batchId: first.batch_id, checkinRound, relayPass })
  // 每筆都能獨立送出，首筆取消或部分重試時也沿用原輪的決定。
  return operations.every(operation => {
    const { directBytes, gasBytes } = serializeOperation(operation)
    return fits(batch, directBytes, gasBytes, MAX_REQUEST_BYTES - CHECKIN_REQUEST_HEADROOM)
  })
}

// operations 已依同一班的 client_seq 排序。保留原順序，只回傳可送的前綴。
export function splitSubmitBatches({ classId, operations, relayPass, relayPassLength = 0 }) {
  if (!Number.isSafeInteger(relayPassLength) || relayPassLength < 0) {
    throw new RangeError('通行碼長度須為非負整數')
  }
  const exactPass = typeof relayPass === 'string'
  // 只有長度時，以每個 UTF-16 碼元最多六個 JSON 位元組計，並保留通行碼欄位的開銷。
  const passEstimate = exactPass ? relayPass : relayPassLength > 0 ? 'x' : undefined
  const passExtraBytes = !exactPass && relayPassLength > 0 ? relayPassLength * 6 - 1 : 0
  const bodies = []
  let batch
  let blocked = null

  function flush() {
    if (batch?.ops.length) bodies.push(batch.prefix + batch.ops.join(',') + ']}')
  }

  for (const op of operations) {
    const { v, op_id, payload, client_seq } = op
    if (utf8Size(JSON.stringify(payload) ?? '') > MAX_PAYLOAD_BYTES) {
      blocked = { opId: op_id, clientSeq: client_seq, reason: 'payload_too_large' }
      break
    }

    const batchId = op.batch_id ?? null
    const checkinRound = op.type === 'submission.set_status' ? op.checkinRound ?? null : null
    const { text, directBytes, gasBytes } = serializeOperation(op)
    if (!batch || batch.v !== v || batch.batchId !== batchId ||
        batch.checkinRound?.round_id !== checkinRound?.round_id ||
        batch.ops.length === MAX_OPERATIONS || !fits(batch, directBytes, gasBytes)) {
      flush()
      batch = startBatch({ classId, v, batchId, checkinRound, relayPass: passEstimate, passExtraBytes })
    }
    if (!fits(batch, directBytes, gasBytes)) {
      blocked = { opId: op_id, clientSeq: client_seq, reason: 'request_too_large' }
      break
    }
    const commaBytes = Number(batch.ops.length > 0)
    batch.directBytes += commaBytes + directBytes
    batch.gasBytes += commaBytes + gasBytes
    batch.ops.push(text)
  }
  flush()

  return { bodies, blocked }
}
