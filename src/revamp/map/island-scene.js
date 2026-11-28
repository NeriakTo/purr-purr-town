import {
  DirectionalLight, Group, HemisphereLight, OrthographicCamera,
  PCFSoftShadowMap, Scene, WebGLRenderer,
} from 'three'
import { readIslandPalette } from './island-palette.js'
import { buildIslandTerrain, ISLAND_PITCH, ISLAND_WIDTH } from './island-terrain.js'
import { observeGpuCompletion } from './island-wave-meter.js'

function addLights(scene, palette) {
  const sky = new HemisphereLight(palette.sky, palette.bounce, 1.85)
  const sun = new DirectionalLight(palette.sun, 1.55)
  sun.position.set(-0.78, 1.32, 0.62).normalize().multiplyScalar(700)
  sun.castShadow = true
  sun.shadow.mapSize.set(2048, 2048)
  Object.assign(sun.shadow.camera, { left: -470, right: 470, top: 470, bottom: -470, near: 1, far: 1540 })
  sun.shadow.bias = -0.0006
  sun.shadow.normalBias = 0.6
  const fill = new DirectionalLight(palette.fill, 0.35)
  fill.position.set(0.9, 0.6, 0.5).multiplyScalar(700)
  scene.add(sky, sun, sun.target, fill)
  return sun.shadow
}

function disposeWorld(world) {
  const resources = new Set()
  world.traverse(node => {
    if (node.geometry) resources.add(node.geometry)
    if (node.material) resources.add(node.material)
    if (node.isInstancedMesh) resources.add(node)
  })
  for (const resource of resources) resource.dispose()
  world.removeFromParent()
}

export function createIsland(area, onLost) {
  const doc = area.ownerDocument
  const canvas = doc.createElement('canvas')
  const context = canvas.getContext('webgl2', {
    antialias: true, alpha: false, depth: true, stencil: false,
    preserveDrawingBuffer: false, powerPreference: 'default',
  })
  if (!context) return null

  canvas.className = 'ppt-map-island'
  canvas.setAttribute('aria-hidden', 'true')
  const scene = new Scene()
  let renderer
  let shadow
  let world
  let disposed = false

  function contextLost(event) {
    event.preventDefault()
    onLost()
  }

  function dispose() {
    if (disposed) return
    disposed = true
    canvas.removeEventListener('webglcontextlost', contextLost)
    canvas.remove()
    try {
      if (world) disposeWorld(world)
      shadow?.dispose()
      renderer?.dispose()
    } finally {
      if (!context.isContextLost()) context.getExtension('WEBGL_lose_context')?.loseContext()
    }
  }

  try {
    const palette = readIslandPalette(area)
    renderer = new WebGLRenderer({ canvas, context, antialias: true })
    renderer.setClearColor(palette.seaDeep)
    renderer.info.autoReset = false
    Object.assign(renderer.shadowMap, { enabled: true, type: PCFSoftShadowMap, autoUpdate: false })
    shadow = addLights(scene, palette)
    const camera = new OrthographicCamera(-ISLAND_WIDTH / 2, ISLAND_WIDTH / 2, 270, -270, 1, 4000)
    camera.position.set(0, 1600 * Math.sin(ISLAND_PITCH), 1600 * Math.cos(ISLAND_PITCH))
    camera.lookAt(0, 0, 0)
    canvas.addEventListener('webglcontextlost', contextLost)

    let geometryKey
    let tiles

    function resize(layout) {
      const { width, height, ratio } = layout
      renderer.setPixelRatio(ratio)
      renderer.setSize(width, height, false)
      camera.top = ISLAND_WIDTH * height / width / 2
      camera.bottom = -camera.top
      camera.updateProjectionMatrix()

      const key = [width, height, layout.key].join('|')
      if (key === geometryKey) return
      if (world) disposeWorld(world)
      world = new Group()
      scene.add(world)
      tiles = buildIslandTerrain(world, layout, palette)
      geometryKey = key
      renderer.shadowMap.needsUpdate = true
    }

    function draw(seconds) {
      if (context.isContextLost()) {
        onLost()
        return
      }
      const started = __PPT_TEST_HOOKS__ ? performance.now() : 0
      const withShadow = renderer.shadowMap.needsUpdate
      tiles.waveTime.value = seconds
      tiles.silhouettes.position.x = Math.sin(seconds * 0.08) * 6
      renderer.info.reset()
      renderer.render(scene, camera)
      if (!canvas.parentNode) area.prepend(canvas)
      if (__PPT_TEST_HOOKS__) {
        const { calls, triangles } = renderer.info.render
        area.dispatchEvent(new CustomEvent('ppt:island-frame', {
          bubbles: true,
          detail: { calls, triangles, shadow: withShadow, seconds, ms: performance.now() - started },
        }))
      }
    }

    function observeCompletion(complete) {
      return observeGpuCompletion(context, doc.defaultView, complete)
    }

    function reportWaveMeasurement(result) {
      if (__PPT_TEST_HOOKS__) {
        area.dispatchEvent(new CustomEvent('ppt:island-wave-measurement', { bubbles: true, detail: result }))
      }
    }

    return { resize, draw, dispose, observeCompletion, reportWaveMeasurement }
  } catch (error) {
    dispose()
    throw error
  }
}
