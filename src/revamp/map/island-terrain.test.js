import { FrontSide, Group, Vector3 } from 'three'
import { expect, it } from 'vitest'
import { readIslandPalette } from './island-palette.js'
import { buildIslandTerrain } from './island-terrain.js'
import { BUILDING_POSITIONS, MAP_FUNCTIONS, PLAZA_POSITION } from './map-layout.js'

it('島上步道的每個三角面都朝上', () => {
  const world = new Group()
  const entry = ([left, top], imageWidth) => ({
    u0: left / 100,
    u1: left / 100 + 0.14,
    v0: top / 100,
    v1: top / 100 + 0.15,
    footV: top / 100 + 0.14,
    imageWidth,
  })
  const palette = readIslandPalette({
    ownerDocument: { defaultView: { getComputedStyle: () => ({ getPropertyValue: () => '#888888' }) } },
  })
  buildIslandTerrain(world, {
    width: 844,
    height: 558,
    buildings: MAP_FUNCTIONS.map(({ code }) => entry(BUILDING_POSITIONS[code], 64)),
    plaza: entry(PLAZA_POSITION, 138),
  }, palette)

  // 步道是接收陰影且使用深度偏移的 Lambert 網格。
  const paths = world.children.filter(mesh =>
    mesh.receiveShadow && mesh.material?.isMeshLambertMaterial && mesh.material.polygonOffset)
  expect(paths).toHaveLength(1)
  const [{ geometry, material }] = paths
  expect(material.side).toBe(FrontSide)
  const indices = geometry.getIndex()
  const positions = geometry.getAttribute('position')
  expect(indices.count).toBeGreaterThan(0)
  const a = new Vector3()
  const b = new Vector3()
  const c = new Vector3()
  let lowestNormalY = 1
  let nonUpwardFaces = 0
  for (let i = 0; i < indices.count; i += 3) {
    a.fromBufferAttribute(positions, indices.getX(i))
    b.fromBufferAttribute(positions, indices.getX(i + 1))
    c.fromBufferAttribute(positions, indices.getX(i + 2))
    const normalY = b.sub(a).cross(c.sub(a)).normalize().y
    lowestNormalY = Math.min(lowestNormalY, normalY)
    if (normalY <= 0) nonUpwardFaces++
  }
  expect(nonUpwardFaces, `共 ${indices.count / 3} 面，法線 Y 最小值為 ${lowestNormalY}`).toBe(0)
})
