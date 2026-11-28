import { createHash } from 'node:crypto'

const namespace = Buffer.from('7d0f4c539a1e4b7a8f352c6e1b90a4d8', 'hex')

// Match ppt.class_default_id.
export function classDefaultId(classId, category, code) {
  const bytes = createHash('sha1').update(namespace).update(`class.create:${classId}:${category}:${code}`)
    .digest().subarray(0, 16)
  bytes[6] = (bytes[6] & 0x0f) | 0x50
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}
