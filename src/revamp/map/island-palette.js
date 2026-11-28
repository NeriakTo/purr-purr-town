const TOKENS = {
  bank: '--ppt-map-3d-bank',
  bounce: '--ppt-map-3d-bounce',
  cream: '--ppt-v4-board-paper',
  fill: '--ppt-map-3d-fill',
  flag: '--ppt-flag-b',
  grass: '--ppt-grass',
  grass2: '--ppt-map-3d-grass2',
  grass3: '--ppt-map-3d-grass3',
  hillTop: '--ppt-map-3d-hill-top',
  ink: '--ppt-ink',
  leaf: ['--ppt-map-3d-leaf-1', '--ppt-map-3d-leaf-2', '--ppt-map-3d-leaf-3', '--ppt-map-3d-leaf-4'],
  ocean: '--ppt-ocean',
  path: '--ppt-map-3d-path',
  path2: '--ppt-map-3d-path2',
  pine: ['--ppt-map-3d-pine-1', '--ppt-map-3d-pine-2', '--ppt-map-3d-pine-3'],
  rock: '--ppt-map-3d-rock',
  rock2: '--ppt-map-3d-rock2',
  sand: '--ppt-sand',
  sand2: '--ppt-map-3d-sand2',
  sandShallow: '--ppt-map-3d-sand-shallow',
  seaDeep: '--ppt-sea-deep',
  seaDeep2: '--ppt-sea-deep-2',
  seaMid: '--ppt-map-3d-sea-mid',
  seaShallow: '--ppt-sea-shallow',
  sky: '--ppt-map-3d-sky',
  stream: '--ppt-map-3d-stream',
  sun: '--ppt-map-3d-sun',
  trunk: '--ppt-map-3d-trunk',
  wetSand: '--ppt-v4-sand-line',
  white: '--ppt-card',
  wood: '--ppt-wood',
  woodDark: '--ppt-wood-dark',
  woodLight: '--ppt-wood-light',
  woodMid: '--ppt-map-3d-wood-mid',
}

// 保留 sRGB 字串。three 的 Color 會依原型規則轉為線性工作色域。
export function readIslandPalette(area) {
  const css = area.ownerDocument.defaultView.getComputedStyle(area)
  const read = name => css.getPropertyValue(name).trim()
  return Object.fromEntries(Object.entries(TOKENS).map(([key, token]) =>
    [key, Array.isArray(token) ? token.map(read) : read(token)]))
}
