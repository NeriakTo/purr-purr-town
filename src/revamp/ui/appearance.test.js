import { readFile } from 'node:fs/promises'
import { expect, test } from 'vitest'

test('新版外觀的色票、字級階梯與陰影採用 12/8 核定值', async () => {
  const css = await readFile(new URL('./look-tokens.css', import.meta.url), 'utf8')
  const values = Object.fromEntries([...css.matchAll(/(--ppt-look-[\w-]+):\s*([^;]+);/g)]
    .map(([, name, value]) => [name.slice('--ppt-look-'.length), value.trim()]))
  expect(values).toMatchObject({
    bg: '#FBF8F3', card: '#FFFFFF', line: '#ECE5D9', 'line-strong': '#DCD3C4',
    text: '#3E4A52', 'text-2': '#6B747B', 'text-3': '#9AA1A7',
    mint: '#7BC496', 'mint-tint': '#EAF6EE', 'mint-deep': '#2F7D52',
    apricot: '#FFD6A5', 'apricot-tint': '#FFF4E6', 'apricot-deep': '#A65F12',
    pink: '#FFADAD', 'pink-tint': '#FFEFEF', 'pink-deep': '#B9383A',
    'sky-tint': '#EAF3FA', 'sky-deep': '#2B6E9E',
    'gray-tint': '#F1EEE8', hover: '#F6F2EA', 'mint-press': '#276B46',
    'danger-line': '#F0C9C7', 'apricot-line': '#EBB06B', track: '#EFE9DF', 'squad-bg': '#F7F3EC',
    'purple-tint': '#F2EDFA', 'purple-deep': '#6B4FA0', 'teal-tint': '#D9F2F2', 'teal-deep': '#256B61',
    'orange-tint': '#FFE5D0', 'orange-deep': '#9A4F10', 'olive-tint': '#F0F3DA', 'olive-deep': '#55612A',
    'shadow-1': '0 1px 2px rgba(62, 50, 35, .06)',
    'shadow-2': '0 1px 2px rgba(62, 50, 35, .05), 0 6px 18px rgba(62, 50, 35, .07)',
    'shadow-3': '0 2px 6px rgba(62, 50, 35, .06), 0 18px 48px rgba(62, 50, 35, .16)',
    font: '-apple-system, "PingFang TC", "Microsoft JhengHei", "Noto Sans TC", sans-serif',
    caption: '500 12px/16px var(--ppt-look-font)', label: '600 13px/18px var(--ppt-look-font)',
    body: '400 14px/22px var(--ppt-look-font)', strong: '700 15px/22px var(--ppt-look-font)',
    title: '700 18px/26px var(--ppt-look-font)', page: '800 22px/30px var(--ppt-look-font)',
    stat: '800 26px/30px var(--ppt-look-font)',
  })
})
