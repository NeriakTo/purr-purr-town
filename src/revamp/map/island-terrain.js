import * as T from 'three'
import { IslandParts, partMatrix, seededRandom } from './island-parts.js'

// 沿用定稿的 816 × 540 參考構圖與南方 40 度正交投影。
export const ISLAND_WIDTH = 816
export const ISLAND_PITCH = 40 * Math.PI / 180
const REF_H = 540
const SIN = Math.sin(ISLAND_PITCH)
const COS = Math.cos(ISLAND_PITCH)
const LAND = 6
function clamp(x, a, b) {
  return x < a ? a : x > b ? b : x
}
function sstep(a, b, x) {
  const t = clamp((x - a) / (b - a), 0, 1)
  return t * t * (3 - 2 * t)
}
function toWorld(u, v, y = 0, viewHeight = REF_H) {
  return {
    x: (u - 0.5) * ISLAND_WIDTH,
    z: ((v - 0.5) * viewHeight + y * COS) / SIN
  }
}
function toScreen(x, y, z, viewHeight) {
  return {
    u: x / ISLAND_WIDTH + 0.5,
    v: (z * SIN - y * COS) / viewHeight + 0.5
  }
}
function segDist(px, pz, ax, az, bx, bz) {
  const dx = bx - ax
  const dz = bz - az
  const L = dx * dx + dz * dz
  const t = L ? clamp(((px - ax) * dx + (pz - az) * dz) / L, 0, 1) : 0
  const qx = ax + dx * t - px
  const qz = az + dz * t - pz
  return {
    d: Math.sqrt(qx * qx + qz * qz),
    t
  }
}
const color = value => new T.Color(value)

/* 西南小灣、東側岬角與東南小島 */
const rnd0 = seededRandom(20261120)
const PH = []
for (let i0 = 0; i0 < 8; i0++) PH.push(rnd0() * 6.283)
function noise(x, z) {
  const u = x / ISLAND_WIDTH
  const v = z / 700
  return 0.5 * Math.sin(u * 9 + PH[0]) * Math.cos(v * 7 + PH[1]) + 0.3 * Math.sin(u * 17 + v * 5 + PH[2]) + 0.2 * Math.cos(u * 4 - v * 13 + PH[3])
}
function noise2(x, z) {
  return Math.sin(x * 0.045 + PH[4]) * Math.cos(z * 0.05 + PH[5]) + 0.5 * Math.sin((x + z) * 0.09 + PH[6])
}
const ISL = {
  A: 0.445 * ISLAND_WIDTH,
  B: 0.425 * REF_H / SIN,
  p: 2.8
}
function W2(u, v, r, k) {
  const w = toWorld(u, v)
  return {
    x: w.x,
    z: w.z,
    r,
    k
  }
}
const COVE = W2(0.335, 0.938, 46, 0.5)
const CAPE = W2(0.94, 0.72, 58, 0.38)
const ISLET = W2(0.955, 0.895, 18)
function gauss(x, z, o) {
  const dx = x - o.x
  const dz = z - o.z
  return Math.exp(-(dx * dx + dz * dz) / (o.r * o.r))
}
function fMain(x, z) {
  return Math.pow(Math.abs(x) / ISL.A, ISL.p) + Math.pow(Math.abs(z) / ISL.B, ISL.p) + noise(x, z) * 0.075 + COVE.k * gauss(x, z, COVE) - CAPE.k * gauss(x, z, CAPE)
}
/* 有號距離（陸上為正）：用 (1-f)/|∇f| 估計，海岸附近夠準，沙灘寬度因此各處一致 */
function sdf(x, z) {
  const e = 1.5
  const f = fMain(x, z)
  const gx = (fMain(x + e, z) - fMain(x - e, z)) / (2 * e)
  const gz = (fMain(x, z + e) - fMain(x, z - e)) / (2 * e)
  const d = (1 - f) / Math.max(1e-4, Math.sqrt(gx * gx + gz * gz))
  const di = ISLET.r - Math.sqrt((x - ISLET.x) * (x - ISLET.x) + (z - ISLET.z) * (z - ISLET.z)) + noise(x * 3, z * 3) * 2.5
  return Math.max(clamp(d, -400, 400), di)
}
/* 丘陵：照像素版的位置（左側兩座、右上一座），改成圓緩的土丘，不做階梯式崖面 */
const HILLS = [[0.10, 0.37, 20, 52], [0.105, 0.64, 16, 50], [0.905, 0.44, 22, 44], [0.50, 0.12, 9, 46]].map((h) => {
  const w = toWorld(h[0], h[1])
  return {
    x: w.x,
    z: w.z,
    H: h[2],
    R: h[3]
  }
})
function hills(x, z) {
  let s = 0
  HILLS.forEach((h) => {
    const dx = x - h.x
    const dz = z - h.z
    s += h.H * Math.exp(-(dx * dx + dz * dz) / (h.R * h.R))
  })
  return s
}

/* ---------- 建場景 ---------- */
export function buildIslandTerrain(world, layout, palette) {
  const {
    width,
    height: mapHeight,
    buildings,
    plaza
  } = layout
  const projectedH = ISLAND_WIDTH * mapHeight / width
  const plazaCenter = toWorld((plaza.u0 + plaza.u1) / 2, (plaza.v0 + plaza.v1) / 2, LAND, projectedH)
  const worldPerPixel = ISLAND_WIDTH / width
  const plazaRadius = plaza.imageWidth ? plaza.imageWidth / 2 * worldPerPixel * 0.85 + 2 : 58

  /* 按鈕底邊中點扣框線是腳點。佔地深為寬的 0.6 倍，用來整平地面、接步道和避開樹木。 */
  const footprints = buildings.map(b => {
    const foot = toWorld((b.u0 + b.u1) / 2, b.footV, LAND, projectedH)
    const halfWidth = Math.max(b.imageWidth, 40) * worldPerPixel / 2
    const depth = halfWidth * 2 * 0.6
    return {
      x0: foot.x - halfWidth,
      x1: foot.x + halfWidth,
      z0: foot.z - depth,
      z1: foot.z,
      door: {
        x: foot.x,
        z: foot.z + 4
      }
    }
  })

  /* 小路：廣場邊緣到每棟正門 */
  const paths = footprints.map((b) => {
    const dx = b.door.x - plazaCenter.x
    const dz = b.door.z - plazaCenter.z
    const L2 = Math.sqrt(dx * dx + dz * dz)
    return {
      ax: plazaCenter.x + dx / L2 * (plazaRadius - 2),
      az: plazaCenter.z + dz / L2 * (plazaRadius - 2),
      bx: b.door.x,
      bz: b.door.z,
      dx: dx / L2,
      dz: dz / L2
    }
  })
  function pathDist(x, z) {
    let m = 1e9
    paths.forEach((p) => {
      m = Math.min(m, segDist(x, z, p.ax, p.az, p.bx, p.bz).d)
    })
    return m
  }

  /* 小溪：從廣場東邊的泉水往南流進海（同像素版的路線） */
  const SP = [[0.662, 0.47], [0.648, 0.535], [0.628, 0.60], [0.61, 0.675], [0.595, 0.755], [0.586, 0.835], [0.58, 0.93], [0.578, 1.02]].map((q) => {
    return toWorld(q[0], q[1], LAND)
  })
  const POND_R = 11
  function streamQ(x, z) {
    let best = {
      d: 1e9,
      s: 0
    }
    let acc = 0
    for (let k = 0; k < SP.length - 1; k++) {
      const a = SP[k]
      const b = SP[k + 1]
      const sl = Math.hypot(b.x - a.x, b.z - a.z)
      const q = segDist(x, z, a.x, a.z, b.x, b.z)
      if (q.d < best.d) best = {
        d: q.d,
        s: acc + q.t * sl
      }
      acc += sl
    }
    const dp = Math.hypot(x - SP[0].x, z - SP[0].z) - POND_R + 6.5
    if (dp < best.d) best = {
      d: Math.max(0, dp),
      s: 0
    }
    return best
  }

  /* 地形高度：沙灘坡、海床、丘陵，建築與廣場底下整平，小溪刻出河道 */
  const flats = footprints.map((b) => {
    return {
      x0: b.x0 - 6,
      x1: b.x1 + 6,
      z0: b.z0 - 6,
      z1: b.z1 + 10
    }
  })
  function heightRaw(x, z) {
    const d = sdf(x, z)
    let h
    if (d >= 0) {
      const t = clamp(d / 26, 0, 1)
      h = LAND * (1 - (1 - t) * (1 - t))
    } else {
      const t2 = clamp(-d / 75, 0, 1)
      h = -17 * (1 - (1 - t2) * (1 - t2))
    }
    const inland = sstep(10, 42, d)
    h += inland * (hills(x, z) + 1.1 * noise2(x, z))
    let m = 0
    flats.forEach((f) => {
      const ex = Math.max(f.x0 - x, 0, x - f.x1)
      const ez = Math.max(f.z0 - z, 0, z - f.z1)
      m = Math.max(m, 1 - sstep(0, 16, Math.sqrt(ex * ex + ez * ez)))
    })
    m = Math.max(m, 1 - sstep(plazaRadius + 2, plazaRadius + 20, Math.hypot(x - plazaCenter.x, z - plazaCenter.z)))
    m = Math.max(m, 0.75 * (1 - sstep(5, 16, pathDist(x, z))))
    if (d > 0) h = h + (LAND - h) * m * sstep(0, 14, d)
    return {
      h,
      d
    }
  }
  /* 溪面高度：沿溪取樣，往下游只降不升 */
  const YW = []
  const STEP = 3
  let totalLen = 0
  for (let k = 0; k < SP.length - 1; k++) totalLen += Math.hypot(SP[k + 1].x - SP[k].x, SP[k + 1].z - SP[k].z)
  function ptAt(s) {
    let acc = 0
    for (let k = 0; k < SP.length - 1; k++) {
      const a = SP[k]
      const b = SP[k + 1]
      const sl = Math.hypot(b.x - a.x, b.z - a.z)
      if (s <= acc + sl) {
        const t = (s - acc) / sl
        return {
          x: a.x + (b.x - a.x) * t,
          z: a.z + (b.z - a.z) * t,
          dx: (b.x - a.x) / sl,
          dz: (b.z - a.z) / sl
        }
      }
      acc += sl
    }
    const e = SP[SP.length - 1]
    const f = SP[SP.length - 2]
    const l2 = Math.hypot(e.x - f.x, e.z - f.z)
    return {
      x: e.x,
      z: e.z,
      dx: (e.x - f.x) / l2,
      dz: (e.z - f.z) / l2
    }
  }
  let prev = 1e9
  for (let s = 0; s <= totalLen; s += STEP) {
    const pt = ptAt(s)
    const y = Math.max(0.3, heightRaw(pt.x, pt.z).h - 1.9)
    prev = Math.min(prev, y)
    YW.push(prev)
  }
  function yw(s) {
    const i = clamp(s / STEP, 0, YW.length - 1)
    const a = Math.floor(i)
    const b = Math.min(a + 1, YW.length - 1)
    return YW[a] + (YW[b] - YW[a]) * (i - a)
  }
  function height(x, z) {
    const r = heightRaw(x, z)
    const q = streamQ(x, z)
    if (q.d < 11 && r.d > -6) {
      const w = yw(q.s)
      const prof = q.d < 7 ? w - 1.6 + 1.6 * (q.d / 7) * (q.d / 7) : w + (r.h - w) * sstep(7, 11, q.d)
      r.h = Math.min(r.h, prof)
      r.stream = 1 - sstep(6, 11, q.d)
    }
    return r
  }

  const groundHeight = (x, z) => height(x, z).h
  const NX = 104
  const X0 = -415
  const X1 = 415
  const Z0 = -(REF_H / 2 + 18 * COS + 14) / SIN
  const Z1 = (REF_H / 2 + 14) / SIN
  const NZ = Math.round((Z1 - Z0) * SIN / 6.6)

  addTerrain()
  addStream()
  const bridges = addFootbridges()
  addPaths()
  const { dx0, zc } = addDock()
  addVegetation()
  return { silhouettes: addSilhouettes(), waveTime: addSea() }

  /* 地形網格與頂點色 */
  function addTerrain() {
    const tg = new T.PlaneGeometry(X1 - X0, Z1 - Z0, NX, NZ)
    tg.rotateX(-Math.PI / 2)
    tg.translate((X0 + X1) / 2, 0, (Z0 + Z1) / 2)
    const tp = tg.attributes.position
    const tcol = new Float32Array(tp.count * 3)
    const c = new T.Color()
    const groundColors = {
      sand: color(palette.sand),
      sand2: color(palette.sand2),
      wet: color(palette.wetSand),
      sandSh: color(palette.sandShallow),
      seaSh: color(palette.seaShallow),
      seaDeep: color(palette.seaDeep),
      grass: color(palette.grass),
      grass2: color(palette.grass2),
      grass3: color(palette.grass3),
      hill: color(palette.hillTop),
      bank: color(palette.bank)
    }
    for (let vi = 0; vi < tp.count; vi++) {
      const x = tp.getX(vi)
      const z = tp.getZ(vi)
      const r = height(x, z)
      const d = r.d
      tp.setY(vi, r.h)
      if (d < 0) {
        c.copy(groundColors.wet).lerp(groundColors.sandSh, sstep(0, -14, d)).lerp(groundColors.seaSh, sstep(-8, -42, d)).lerp(groundColors.seaDeep, sstep(-42, -95, d))
      } else {
        c.copy(groundColors.wet).lerp(groundColors.sand, sstep(-2, 9, d)).lerp(x > 0 || z > 120 ? groundColors.sand2 : groundColors.sand, 0.3 * sstep(6, 16, d))
        const g = c.clone().copy(groundColors.grass).lerp(groundColors.grass2, 0.5 + 0.5 * noise2(x * 0.6, z * 0.6)).lerp(groundColors.grass3, 0.4 * clamp(noise(x * 2, z * 2), 0, 1))
        g.lerp(groundColors.hill, clamp(hills(x, z) / 18, 0, 1) * 0.8)
        c.lerp(g, sstep(11, 26, d))
        if (r.stream) c.lerp(groundColors.bank, r.stream * 0.8)
      }
      tcol[vi * 3] = c.r
      tcol[vi * 3 + 1] = c.g
      tcol[vi * 3 + 2] = c.b
    }
    tg.setAttribute('color', new T.BufferAttribute(tcol, 3))
    tg.computeVertexNormals()
    const terrain = new T.Mesh(tg, new T.MeshLambertMaterial({
      vertexColors: true
    }))
    terrain.receiveShadow = true
    world.add(terrain)
  }


  /* 溪水（泉水的小池加一條帶子），到海岸就停，免得和海面重疊 */
  function addStream() {
    const sw = new IslandParts()
    sw.add(new T.CircleGeometry(POND_R + 0.5, 24).rotateX(-Math.PI / 2), palette.stream, partMatrix(SP[0].x, yw(0), SP[0].z))
    const spos = []
    const sidx = []
    for (let s2 = 0; s2 <= totalLen; s2 += 3) {
      const q2 = ptAt(s2)
      if (heightRaw(q2.x, q2.z).h < 0.9) break
      const y2 = yw(s2)
      const nx = -q2.dz
      const nz = q2.dx
      const n0 = spos.length / 3
      spos.push(q2.x + nx * 6.6, y2, q2.z + nz * 6.6, q2.x - nx * 6.6, y2, q2.z - nz * 6.6)
      if (n0) sidx.push(n0 - 2, n0, n0 - 1, n0 - 1, n0, n0 + 1)
    }
    const rg = new T.BufferGeometry()
    rg.setAttribute('position', new T.Float32BufferAttribute(spos, 3))
    rg.setIndex(sidx)
    rg.computeVertexNormals()
    sw.add(rg, palette.stream, new T.Matrix4())
    const streamMesh = new T.Mesh(sw.geometry(), new T.MeshLambertMaterial({
      vertexColors: true,
      side: T.DoubleSide
    }))
    streamMesh.receiveShadow = true
    world.add(streamMesh)
  }


  /* 木橋：小路跨過小溪的地方，微拱、兩側欄杆 */
  function addFootbridges() {
    const bridges = []
    const bp = new IslandParts()
    paths.forEach((p) => {
      for (let k = 0; k < SP.length - 1; k++) {
        const a = SP[k]
        const b = SP[k + 1]
        const den = (p.bx - p.ax) * (b.z - a.z) - (p.bz - p.az) * (b.x - a.x)
        if (Math.abs(den) < 1e-6) continue
        const t = ((a.x - p.ax) * (b.z - a.z) - (a.z - p.az) * (b.x - a.x)) / den
        const u = ((a.x - p.ax) * (p.bz - p.az) - (a.z - p.az) * (p.bx - p.ax)) / den
        if (t > 0 && t < 1 && u >= 0 && u <= 1) bridges.push({
          x: p.ax + (p.bx - p.ax) * t,
          z: p.az + (p.bz - p.az) * t,
          dx: p.dx,
          dz: p.dz
        })
      }
    })
    bridges.forEach((br) => {
      const ry = Math.atan2(br.dx, br.dz)
      const y0 = Math.max(groundHeight(br.x - br.dx * 16, br.z - br.dz * 16), groundHeight(br.x + br.dx * 16, br.z + br.dz * 16), LAND - 0.5) + 0.4
      const pts = []
      for (let k = 0; k <= 6; k++) {
        const tt = -16 + k * 32 / 6
        pts.push([tt, y0 + 2.6 * (1 - tt / 16 * (tt / 16))])
      }
      function place(lx, ly, lz) {
        return [br.x + Math.cos(ry) * lx + Math.sin(ry) * lz, ly, br.z - Math.sin(ry) * lx + Math.cos(ry) * lz]
      }
      for (let k2 = 0; k2 < 6; k2++) {
        const a = pts[k2]
        const b = pts[k2 + 1]
        const mid = place(0, (a[1] + b[1]) / 2, (a[0] + b[0]) / 2)
        const ang = Math.atan2(b[1] - a[1], b[0] - a[0])
        bp.boxC(12, 1.4, 5.6, k2 % 2 ? palette.wood : palette.woodLight, mid[0], mid[1], mid[2], -ang, ry, 0);
        [-6.4, 6.4].forEach((side) => {
          const m2 = place(side, (a[1] + b[1]) / 2 + 3.6, (a[0] + b[0]) / 2)
          bp.boxC(1, 1, 5.8, palette.woodDark, m2[0], m2[1], m2[2], -ang, ry, 0)
        })
      }
      [-15, -5, 5, 15].forEach((lz) => {
        [-6.4, 6.4].forEach((side) => {
          const yb = y0 + 2.6 * (1 - lz / 16 * (lz / 16))
          const m3 = place(side, yb + 1.6, lz)
          bp.boxC(1.3, 4.6, 1.3, palette.woodDark, m3[0], m3[1], m3[2], 0, ry, 0)
        })
      })
    })
    if (bridges.length) {
      const bm = new T.Mesh(bp.geometry(), new T.MeshLambertMaterial({
        vertexColors: true
      }))
      bm.castShadow = true
      bm.receiveShadow = true
      world.add(bm)
    }
    return bridges
  }


  /* 小路：中間淺、兩邊深一階的帶子，貼著地形，過橋那一段不畫 */
  function addPaths() {
    const ppos = []
    const pcol = []
    const pidx = []
    const cP = color(palette.path)
    const cP2 = color(palette.path2)
    paths.forEach((p) => {
      const len = Math.hypot(p.bx - p.ax, p.bz - p.az)
      const nx = -p.dz
      const nz = p.dx
      let prevOK = false
      for (let s3 = 0; s3 <= len + 0.01; s3 += 5) {
        const x = p.ax + p.dx * s3
        const z = p.az + p.dz * s3
        const nearBridge = bridges.some((br) => {
          return Math.hypot(x - br.x, z - br.z) < 15
        })
        if (nearBridge) {
          prevOK = false
          continue
        }
        const n0 = ppos.length / 3;
        [-4.6, 0, 4.6].forEach((o) => {
          const xx = x + nx * o
          const zz = z + nz * o
          ppos.push(xx, groundHeight(xx, zz) + 0.35, zz)
          const cc = o ? cP2 : cP
          pcol.push(cc.r, cc.g, cc.b)
        })
        if (prevOK) pidx.push(n0 - 3, n0 - 2, n0, n0 - 2, n0 + 1, n0, n0 - 2, n0 - 1, n0 + 1, n0 - 1, n0 + 2, n0 + 1)
        prevOK = true
      }
    })
    const pg = new T.BufferGeometry()
    pg.setAttribute('position', new T.Float32BufferAttribute(ppos, 3))
    pg.setAttribute('color', new T.Float32BufferAttribute(pcol, 3))
    pg.setIndex(pidx)
    pg.computeVertexNormals()
    const pathMesh = new T.Mesh(pg, new T.MeshLambertMaterial({
      vertexColors: true,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2
    }))
    pathMesh.receiveShadow = true
    world.add(pathMesh)
  }


  /* 碼頭與小船：在西南的小灣裡 */
  function addDock() {
    const dk = new IslandParts()
    const dx0 = COVE.x
    let zc = 200
    while (zc < 340 && sdf(dx0, zc) > 0) zc += 1
    const zA = zc - 14
    const zB = zc + 44
    const dy = 3
    for (let zz = zA, k4 = 0; zz < zB; zz += 4, k4++) dk.box(13, 1.1, 3.5, k4 % 3 === 1 ? palette.woodLight : palette.wood, dx0, dy, zz + 1.75);
    [-6, 6].forEach((sx) => {
      dk.box(0.9, 1.4, zB - zA, palette.woodMid, dx0 + sx, dy - 0.6, (zA + zB) / 2)
    })
    for (let zp = zA + 6; zp <= zB; zp += 12) [-6.6, 6.6].forEach((sx) => {
      dk.cyl(1.1, 1.1, 12, 7, palette.woodDark, dx0 + sx, -8, zp)
    })
    dk.cyl(1.3, 1.6, 3, 8, palette.ink, dx0 + 4.5, dy + 1.1, zB - 3)
    /* 小船：碗形船身、海洋藍腰帶、木甲板、桅杆、米白三角帆（帆面朝鏡頭） */
    const bx = dx0 + 28
    const bz = zc + 30
    const by = 0.2
    const q = 1.5
    dk.geo(new T.SphereGeometry(1, 14, 7, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), palette.cream, bx, by + 2.4 * q, bz, 0, 0, 0, 13 * q, 5 * q, 5.6 * q)
    dk.geo(new T.CylinderGeometry(1, 1, 1, 16), palette.ocean, bx, by + 1.9 * q, bz, 0, 0, 0, 13.25 * q, 1.1 * q, 5.8 * q)
    dk.geo(new T.CylinderGeometry(1, 1, 1, 16), palette.wood, bx, by + 2.6 * q, bz, 0, 0, 0, 12.2 * q, 0.5 * q, 4.9 * q)
    dk.cyl(0.55 * q, 0.6 * q, 24 * q, 6, palette.woodDark, bx - q, by + 2.6 * q, bz)
    dk.prism(0.5 * q, 18 * q, 12 * q, palette.cream, bx - q, by + 6 * q, bz + 0.3 * q, Math.PI / 2)
    dk.boxC(5 * q, 2.4 * q, 0.4 * q, palette.flag, bx + 1.6 * q, by + 25.6 * q, bz)
    const dockMesh = new T.Mesh(dk.geometry(), new T.MeshLambertMaterial({
      vertexColors: true
    }))
    dockMesh.castShadow = true
    dockMesh.receiveShadow = true
    world.add(dockMesh)
    return { dx0, zc }
  }


  /* 樹林（圓樹與針葉樹兩種，各一次 draw call）與石頭 */
  function addVegetation() {
    const rnd = seededRandom(1115)
    const trees = []
    function screenHit(x, y0, z, rad, top) {
      const a = toScreen(x, y0, z, projectedH)
      const b = toScreen(x, y0 + top, z, projectedH)
      const r = rad / ISLAND_WIDTH
      const pad = 0.004
      return buildings.concat(plaza).some((q) => {
        return a.u + r > q.u0 - pad && a.u - r < q.u1 + pad && a.v + 0.004 > q.v0 - pad && b.v - 0.004 < q.v1 + pad
      })
    }
    function freeAt(x, z, need) {
      if (sdf(x, z) < need.coast) return false
      if (Math.hypot(x - plazaCenter.x, z - plazaCenter.z) < plazaRadius + 14) return false
      if (pathDist(x, z) < need.path) return false
      if (streamQ(x, z).d < need.stream) return false
      if (Math.abs(x - dx0) < 22 && z > zc - 40) return false
      return !flats.some((f) => {
        return x > f.x0 - 10 && x < f.x1 + 10 && z > f.z0 - 10 && z < f.z1 + 10
      })
    }
    let tries = 14000
    while (tries-- > 0 && trees.length < 175) {
      const u = rnd()
      const v = rnd()
      const dense = u > 0.81 || u < 0.17 && v < 0.32 || v > 0.74 && (u < 0.2 || u > 0.72) || v < 0.19 && u > 0.44 && u < 0.58
      if (!dense && rnd() > 0.05) continue
      const w0 = toWorld(u, v, LAND)
      const sc = 0.82 + rnd() * 0.42
      const kind = (hills(w0.x, w0.z) > 6 || u > 0.84) && rnd() < 0.6 ? 1 : 0
      if (!freeAt(w0.x, w0.z, {
        coast: 17,
        path: 11,
        stream: 14
      })) continue
      const y0 = groundHeight(w0.x, w0.z)
      if (screenHit(w0.x, y0, w0.z, 9 * sc, (kind ? 26 : 22) * sc)) continue
      if (trees.some((t) => {
        return Math.hypot(t.x - w0.x, t.z - w0.z) < 12.5 * Math.max(sc, t.s)
      })) continue
      trees.push({
        x: w0.x,
        z: w0.z,
        y: y0,
        s: sc,
        kind,
        ry: rnd() * 6.283,
        ci: Math.floor(rnd() * 4)
      })
    }
    [[ISLET.x - 4, ISLET.z - 3, 1], [ISLET.x + 7, ISLET.z + 2, 1], [ISLET.x - 9, ISLET.z + 6, 0]].forEach((q) => {
      trees.push({
        x: q[0],
        z: q[1],
        y: groundHeight(q[0], q[1]),
        s: 0.75,
        kind: q[2],
        ry: 0,
        ci: 1
      })
    })
    const nR = trees.filter((t) => {
      return !t.kind
    }).length
    const nC = trees.length - nR
    const trunkG = new T.CylinderGeometry(0.9, 1.3, 1, 5, 1, true).translate(0, 0.5, 0)
    const roundG = new T.DodecahedronGeometry(1, 0)
    const coneG = function () {
      const p2 = new IslandParts()
      p2.geo(new T.ConeGeometry(7.5, 11, 7), palette.white, 0, 9.5, 0)
      p2.geo(new T.ConeGeometry(5.4, 9, 7), palette.white, 0, 16, 0, 0, 0.4, 0)
      const g2 = p2.geometry()
      g2.deleteAttribute('color')
      return g2
    }()
    const leafMat = new T.MeshLambertMaterial({
      flatShading: true
    })
    const trunks = new T.InstancedMesh(trunkG, new T.MeshLambertMaterial({
      color: palette.trunk
    }), trees.length)
    const rounds = new T.InstancedMesh(roundG, leafMat, Math.max(1, nR))
    const cones = new T.InstancedMesh(coneG, leafMat, Math.max(1, nC))
    let iR = 0
    let iC = 0
    const lc = new T.Color()
    trees.sort((a, b) => {
      return a.z - b.z
    }).forEach((t, k) => {
      const th = t.kind ? 5 : 8
      trunks.setMatrixAt(k, partMatrix(t.x, t.y - 0.5, t.z, 0, 0, 0, t.s, th * t.s + 0.5, t.s))
      if (t.kind) {
        cones.setMatrixAt(iC, partMatrix(t.x, t.y, t.z, 0, t.ry, 0, t.s))
        cones.setColorAt(iC++, lc.set(palette.pine[t.ci % 3]))
      } else {
        rounds.setMatrixAt(iR, partMatrix(t.x, t.y + (th + 6.5) * t.s, t.z, 0, t.ry, 0, 8.6 * t.s, 9.2 * t.s, 8.6 * t.s))
        rounds.setColorAt(iR++, lc.set(palette.leaf[t.ci]))
      }
    })
    rounds.count = iR
    cones.count = iC;
    [trunks, rounds, cones].forEach((m) => {
      m.castShadow = true
      m.receiveShadow = true
      m.instanceMatrix.needsUpdate = true
      if (m.instanceColor) m.instanceColor.needsUpdate = true
      m.computeBoundingSphere()
      world.add(m)
    })
    /* 石頭：泉水邊、沿岸、岬角、小小島 */
    const rocks = []
    for (let k5 = 0; k5 < 6; k5++) {
      const a2 = k5 / 6 * 6.283 + 0.4
      rocks.push([SP[0].x + Math.cos(a2) * 15, SP[0].z + Math.sin(a2) * 13, 2.4 + k5 % 3])
    }
    const rr2 = seededRandom(77)
    for (let k6 = 0; k6 < 400 && rocks.length < 24; k6++) {
      const xr = (rr2() - 0.5) * 2 * 400
      const zr = (rr2() - 0.5) * 2 * 330
      const dd = sdf(xr, zr)
      if (dd > -1 && dd < 4 && !(Math.abs(xr - dx0) < 30 && zr > 150) && streamQ(xr, zr).d > 20 && !screenHit(xr, 0, zr, 6, 6)) rocks.push([xr, zr, 2.5 + rr2() * 3.5])
    }
    [[CAPE.x + 30, CAPE.z - 6, 5], [CAPE.x + 36, CAPE.z + 6, 3.5], [ISLET.x + 12, ISLET.z - 8, 3.4], [ISLET.x - 14, ISLET.z + 4, 2.6]].forEach((q) => {
      rocks.push(q)
    })
    const rockMesh = new T.InstancedMesh(new T.IcosahedronGeometry(1, 0), new T.MeshLambertMaterial({
      flatShading: true
    }), rocks.length)
    rocks.forEach((q, k) => {
      rockMesh.setMatrixAt(k, partMatrix(q[0], groundHeight(q[0], q[1]) + q[2] * 0.25, q[1], k * 0.7, k * 1.3, 0, q[2] * 1.2, q[2] * 0.75, q[2]))
      rockMesh.setColorAt(k, lc.set(k % 3 ? palette.rock : palette.rock2))
    })
    rockMesh.castShadow = true
    rockMesh.receiveShadow = true
    rockMesh.computeBoundingSphere()
    world.add(rockMesh)
  }


  /* 水下生物剪影：比海床深一階的單色，畫在海床上，隔著海面看得到 */
  function addSilhouettes() {
    const sil = new IslandParts()
    function shapeAt(shape, u, v, sc, rot) {
      const w2 = toWorld(u, v, 0)
      const g = new T.ShapeGeometry(shape, 6)
      g.rotateX(-Math.PI / 2)
      sil.add(g, palette.seaDeep2, partMatrix(w2.x, groundHeight(w2.x, w2.z) + 0.5, w2.z, 0, rot || 0, 0, sc, 1, sc / SIN))
    }
    const ray = new T.Shape()
    ray.moveTo(0, -9)
    ray.quadraticCurveTo(7, -6, 16, 1)
    ray.quadraticCurveTo(6, 2, 2, 8)
    ray.lineTo(0.6, 18)
    ray.lineTo(-0.6, 18)
    ray.lineTo(-2, 8)
    ray.quadraticCurveTo(-6, 2, -16, 1)
    ray.quadraticCurveTo(-7, -6, 0, -9)
    function fish(s, ox, oy) {
      s.moveTo(ox - 5, oy)
      s.quadraticCurveTo(ox - 1, oy - 3, ox + 3, oy)
      s.lineTo(ox + 6, oy - 2.4)
      s.lineTo(ox + 6, oy + 2.4)
      s.lineTo(ox + 3, oy)
      s.quadraticCurveTo(ox - 1, oy + 3, ox - 5, oy)
    }
    const school = [];
    [[0, 0], [13, -6], [14, 7], [27, 1], [26, -11], [40, -4]].forEach((q) => {
      const s = new T.Shape()
      fish(s, q[0], q[1])
      school.push(s)
    })
    const turtle = new T.Shape()
    turtle.absellipse(0, 0, 8, 10, 0, Math.PI * 2, false, 0)
    const flips = [[-9, -5, 0.6], [9, -5, -0.6], [-7, 8, -0.5], [7, 8, 0.5]].map((q) => {
      const s = new T.Shape()
      s.absellipse(q[0], q[1], 4.5, 2.2, 0, Math.PI * 2, false, q[2])
      return s
    })
    const head = new T.Shape()
    head.absellipse(0, -13, 3, 3.6, 0, Math.PI * 2, false, 0)
    const tail = new T.Shape()
    tail.moveTo(0, 6)
    tail.lineTo(-1.5, -2)
    tail.quadraticCurveTo(-8, -3, -12, -9)
    tail.quadraticCurveTo(-5, -6, 0, -4)
    tail.quadraticCurveTo(5, -6, 12, -9)
    tail.quadraticCurveTo(8, -3, 1.5, -2)
    tail.lineTo(0, 6)
    shapeAt(ray, 0.905, 0.07, 1.25, 0.5)
    school.forEach((s) => {
      shapeAt(s, 0.03, 0.06, 1, 0.1)
    });
    [turtle, head].concat(flips).forEach((s) => {
      shapeAt(s, 0.05, 0.86, 1.05, 0.7)
    })
    shapeAt(tail, 0.79, 0.965, 1.2, 0)
    const silMesh = new T.Mesh(sil.geometry(), new T.MeshBasicMaterial({
      vertexColors: true,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2
    }))
    world.add(silMesh)
    return silMesh
  }


  /* 海面：半透明，看得到海床的深淺；波動在頂點著色器裡算，只改一個時間值 */
  function addSea() {
    const wg = new T.PlaneGeometry(X1 - X0, Z1 - Z0 + 40, 40, 34)
    wg.rotateX(-Math.PI / 2)
    wg.translate((X0 + X1) / 2, 0, (Z0 + Z1) / 2)
    const wmat = new T.MeshLambertMaterial({
      color: palette.seaMid,
      transparent: true,
      opacity: 0.42,
      depthWrite: false
    })
    const uTime = {
      value: 0
    }
    wmat.onBeforeCompile = function (sh) {
      sh.uniforms.uTime = uTime
      sh.vertexShader = 'uniform float uTime;\nfloat wH(vec2 p){return 0.45*sin(p.x*0.045+uTime*0.9)+0.3*cos(p.y*0.06-uTime*0.7)+0.22*sin((p.x+p.y)*0.08+uTime*1.3)+0.14*sin(p.x*0.16-p.y*0.11+uTime*1.7);}\n' + sh.vertexShader.replace('#include <beginnormal_vertex>', 'float e=1.5;vec2 q=position.xz;float hx=wH(q+vec2(e,0.))-wH(q-vec2(e,0.));float hz=wH(q+vec2(0.,e))-wH(q-vec2(0.,e));vec3 objectNormal=normalize(vec3(-hx*9.0,2.0*e,-hz*9.0));').replace('#include <begin_vertex>', 'vec3 transformed=vec3(position);transformed.y+=wH(position.xz);')
    }
    const water = new T.Mesh(wg, wmat)
    water.renderOrder = 2
    world.add(water)
    return uTime
  }
}
