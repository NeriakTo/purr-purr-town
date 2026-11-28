import {
  BoxGeometry, BufferAttribute, BufferGeometry, Color, CylinderGeometry,
  Euler, Float32BufferAttribute, Matrix4, Quaternion, Vector3,
} from 'three'

export function seededRandom(seed) {
  return () => {
    seed = (seed + 0x6D2B79F5) | 0
    let value = Math.imul(seed ^ seed >>> 15, 1 | seed)
    value = value + Math.imul(value ^ value >>> 7, 61 | value) ^ value
    return ((value ^ value >>> 14) >>> 0) / 4294967296
  }
}

const angle = new Euler()
const rotation = new Quaternion()
const position = new Vector3()
const scale = new Vector3()

export function partMatrix(x, y, z, rx = 0, ry = 0, rz = 0, sx = 1, sy = sx, sz = sx) {
  rotation.setFromEuler(angle.set(rx, ry, rz, 'YXZ'))
  return new Matrix4().compose(position.set(x, y, z), rotation, scale.set(sx, sy, sz))
}

// 碼頭、橋、船和剪影由小零件合成帶頂點色的網格，避免逐件送繪製呼叫。
export class IslandParts {
  items = []

  add(geometry, color, matrix) {
    this.items.push({ geometry, color, matrix })
  }

  box(w, h, d, color, x, y, z, ry) {
    this.boxC(w, h, d, color, x, y + h / 2, z, 0, ry)
  }

  boxC(w, h, d, color, x, y, z, rx, ry, rz) {
    this.add(new BoxGeometry(w, h, d), color, partMatrix(x, y, z, rx, ry, rz))
  }

  cyl(rt, rb, h, segments, color, x, y, z) {
    this.add(new CylinderGeometry(rt, rb, h, segments), color, partMatrix(x, y + h / 2, z))
  }

  prism(w, h, d, color, x, y, z, ry) {
    const x0 = -w / 2, x1 = w / 2, z0 = -d / 2, z1 = d / 2
    const a = [x0, 0, z0], b = [x0, 0, z1], c = [x0, h, 0]
    const a2 = [x1, 0, z0], b2 = [x1, 0, z1], c2 = [x1, h, 0]
    const faces = [a, b, c, a2, c2, b2, b, c2, c, b, b2, c2, a, c2, a2, a, c, c2, a, b2, b, a, a2, b2]
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new Float32BufferAttribute(faces.flat(), 3))
    geometry.computeVertexNormals()
    this.add(geometry, color, partMatrix(x, y, z, 0, ry))
  }

  geo(geometry, color, ...placement) {
    this.add(geometry, color, partMatrix(...placement))
  }

  geometry() {
    const vertices = this.items.reduce((total, { geometry }) =>
      total + (geometry.index ?? geometry.attributes.position).count, 0)
    const positions = new Float32Array(vertices * 3)
    const normals = new Float32Array(positions.length)
    const colors = new Float32Array(positions.length)
    const color = new Color()
    let offset = 0

    for (const part of this.items) {
      const geometry = part.geometry.index ? part.geometry.toNonIndexed() : part.geometry
      geometry.applyMatrix4(part.matrix)
      const { position, normal } = geometry.attributes
      positions.set(position.array, offset)
      normals.set(normal.array, offset)
      color.set(part.color)
      for (let i = 0; i < position.count; i++) {
        colors[offset] = color.r
        colors[offset + 1] = color.g
        colors[offset + 2] = color.b
        offset += 3
      }
      geometry.dispose()
      if (geometry !== part.geometry) part.geometry.dispose()
    }
    this.items.length = 0

    return new BufferGeometry()
      .setAttribute('position', new BufferAttribute(positions, 3))
      .setAttribute('normal', new BufferAttribute(normals, 3))
      .setAttribute('color', new BufferAttribute(colors, 3))
  }
}
