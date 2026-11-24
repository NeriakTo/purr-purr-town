import { readdir, readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// 巢狀確認小框與撤不了小框的原始碼規則：不另做遮罩與疊層、不另掛事件監聽（都走共用視窗那一套）、
// 不新增動畫、轉場、色碼與樣式變數、不匯入現行網頁的確認小框。只讀原始檔字串，不執行任何模組。
const root = fileURLToPath(new URL('..', import.meta.url))
const revampRoot = join(root, 'src', 'revamp')
const OWN_DIRS = ['nested', 'undo-blocked'].map(dir => join(revampRoot, dir))
const UI_CSS = join(revampRoot, 'ui', 'ui.css')

const isTestFile = file => /\.test\.[jt]sx?$/.test(file)

async function ownFiles(extensions) {
  const files = []
  for (const dir of OWN_DIRS) {
    const entries = await readdir(dir, { withFileTypes: true })
    files.push(...entries
      .filter(entry => entry.isFile() && extensions.some(extension => entry.name.endsWith(extension)) && !isTestFile(entry.name))
      .map(entry => join(dir, entry.name)))
  }
  return files.sort()
}

// 註解不算（說明文字可能提到這些字）。
const stripComments = source => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1')

const RULES = Object.freeze({
  '掛事件監聽': /\baddEventListener\b/,
  '固定定位': /position\s*:\s*fixed|position:\s*['"]fixed['"]/,
  '層級': /z-index|zIndex/,
  '動畫或轉場': /\banimation\b|\btransition\b|@keyframes/,
  '色碼': /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/,
  '新的樣式變數': /(^|[{;\s])--[\w-]+\s*:/,
  '現行網頁的確認小框': /CompactDialog/,
})

function violations(name, source) {
  const code = stripComments(source)
  return Object.entries(RULES).filter(([, pattern]) => pattern.test(code)).map(([rule]) => `${name}：${rule}`)
}

// ui.css 裡這一包附加的規則：選擇器以 .ppt-dialog--compact 開頭的整段。
function compactRules(css) {
  return [...stripComments(css).matchAll(/(^|\n)(\.ppt-dialog--compact[^{]*)\{([^}]*)\}/g)].map(match => `${match[2]}{${match[3]}}`)
}

describe('巢狀確認小框與撤不了小框的原始碼規則', () => {
  it('nested/ 與 undo-blocked/ 的程式與樣式：沒有掛事件監聽、固定定位、層級、動畫或轉場、色碼、新的樣式變數，也沒有匯入現行網頁的確認小框', async () => {
    const files = await ownFiles(['.js', '.jsx', '.css'])
    expect(files.map(file => relative(revampRoot, file))).toEqual([
      'nested/NestedActions.jsx', 'nested/nested-dialog.js', 'nested/nested.css',
      'undo-blocked/UndoBlockedBody.jsx', 'undo-blocked/open-undo-blocked.js', 'undo-blocked/undo-blocked-cards.js', 'undo-blocked/undo-blocked.css',
    ])
    const found = []
    for (const file of files) found.push(...violations(relative(root, file), await readFile(file, 'utf8')))
    expect(found).toEqual([])
  })

  it('ui.css 裡小框的規則只有寬、內距、捲動、標題與內文字級：沒有固定定位、層級、動畫或轉場、色碼、新的樣式變數', async () => {
    const rules = compactRules(await readFile(UI_CSS, 'utf8'))
    expect(rules.map(rule => rule.split('{')[0].trim())).toEqual([
      '.ppt-dialog--compact', '.ppt-dialog--compact__title', '.ppt-dialog--compact__body',
    ])
    expect(rules.flatMap(rule => violations('ui.css 小框規則', rule))).toEqual([])
  })

  it('對照組：每一條規則都抓得到違規的寫法，正常寫法不會誤判', () => {
    const bad = {
      '掛事件監聽': "document.addEventListener('keydown', onKey)",
      '固定定位': '.x { position: fixed; }',
      '層級': '.x { z-index: 60; }',
      '動畫或轉場': '.x { transition: opacity .2s; }',
      '色碼': '.x { color: #1F6F9F; }',
      '新的樣式變數': '.x { --ppt-nested-gap: 8px; }',
      '現行網頁的確認小框': "import CompactDialog from '../../components/common/CompactDialog.jsx'",
    }
    for (const [rule, sample] of Object.entries(bad)) {
      expect(violations('對照', sample), rule).toContain(`對照：${rule}`)
    }
    expect(violations('對照', "const style = { zIndex: 3 }")).toContain('對照：層級')
    expect(violations('對照', '.x { animation: ppt-rise-in .18s; }')).toContain('對照：動畫或轉場')
    expect(violations('對照', '/* 不另掛 addEventListener、不寫 z-index */ .x { color: var(--ppt-text); margin: -8px 0 0; }')).toEqual([])
    expect(compactRules('.ppt-dialog { color: red }\n.ppt-dialog--compact { padding: 18px; }\n.ppt-dialog--compact__title { margin: 0; }'))
      .toEqual(['.ppt-dialog--compact { padding: 18px; }', '.ppt-dialog--compact__title { margin: 0; }'])
  })
})
