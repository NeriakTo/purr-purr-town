const files = import.meta.glob('./backdrop/*.webp', { eager: true, query: '?no-inline', import: 'default' })
const images = Object.fromEntries(Object.entries(files).map(([path, url]) => [
  path.slice(path.lastIndexOf('/') + 1, path.lastIndexOf('.')), url,
]))

export function islandBackdrop(area) {
  const tier = readMapTier(area)
  return tier && images[`island-${Math.max(1024, tier.minWidth)}-2x`]
}

export function bandBackdrop(highDensity) {
  return images[highDensity ? 'band-2x' : 'band-1x']
}

export function createDecorationLoader() {
  const images = new Map()
  return src => {
    if (!images.has(src)) {
      const image = new Image()
      image.src = src
      const ready = image.decode().then(() => image, () => {
        images.delete(src)
        return null
      })
      images.set(src, ready)
    }
    return images.get(src)
  }
}
import { readMapTier } from './map-layout.js'
