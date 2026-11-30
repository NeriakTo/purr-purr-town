import { illustratedLayout, readMapTier } from './map-layout.js'

// 舊 3D 場景的圖盒與腳印尺寸（CSS px），由測試入口選用。
const ARTWORK_SIZES = {
  76: {
    tasks: [42, 49], history: [41, 52], shop: [43, 51], wealth: [39, 52], tools: [22, 52],
    seating: [44, 44], squads: [42, 40], comments: [44, 50], settings: [43, 44], plaza: [104, 84],
  },
  100: {
    tasks: [61, 72], history: [60, 76], shop: [63, 75], wealth: [57, 76], tools: [32, 76],
    seating: [65, 65], squads: [62, 59], comments: [65, 73], settings: [62, 65], plaza: [104, 84],
  },
  124: {
    tasks: [81, 94], history: [79, 100], shop: [83, 98], wealth: [75, 100], tools: [42, 100],
    seating: [85, 85], squads: [81, 77], comments: [85, 97], settings: [82, 85], plaza: [104, 84],
  },
}

export function readMapArtwork(area) {
  const tier = readMapTier(area)
  return tier && area.getClientRects().length ? illustratedLayout(tier) : undefined
}

export function readLiveIslandArtwork(area) {
  const tier = readMapTier(area)
  return tier && area.getClientRects().length ? ARTWORK_SIZES[tier.height] : undefined
}

const files = import.meta.glob('./artwork/*.webp', { eager: true, query: '?no-inline', import: 'default' })
const images = Object.fromEntries(Object.entries(files).map(([path, url]) => [
  path.slice(path.lastIndexOf('/') + 1, path.lastIndexOf('.')), url,
]))

export function mapArtworkUrl(code, density) {
  return images[`${code}-${density}x`]
}
