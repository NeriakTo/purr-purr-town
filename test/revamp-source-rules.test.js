import { readdir, readFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// 新版前端（src/revamp/）的原始碼規則：不沿用現行程式、色值只經樣式變數、樣式不向外部載入。
// 只讀原始檔字串，不執行任何模組。
const root = fileURLToPath(new URL('..', import.meta.url))
const srcRoot = join(root, 'src')
const revampRoot = join(srcRoot, 'revamp')
const testingRoot = join(revampRoot, 'testing')
const tokensFile = join(revampRoot, 'ui', 'tokens.css')

function isInside(path, dir) {
  const rel = relative(dir, path)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

async function listFiles(dir, extensions) {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true })
  return entries
    .filter(entry => entry.isFile() && extensions.some(extension => entry.name.endsWith(extension)))
    .map(entry => join(entry.parentPath, entry.name))
    .sort()
}

const isTestFile = file => /\.test\.[jt]sx?$/.test(file)

// 靜態匯入、匯出轉手、副作用匯入與動態匯入的路徑字串。
const IMPORT_PATTERNS = [
  /\b(?:import|export)\s[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]/g,
  /\bimport\s*['"]([^'"]+)['"]/g,
  /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
]

function importSpecifiers(source) {
  const specifiers = []
  for (const pattern of IMPORT_PATTERNS) {
    for (const match of source.matchAll(pattern)) specifiers.push(match[1])
  }
  return specifiers
}

// 相對路徑以檔案所在資料夾解析；以 / 開頭的照 Vite 設定以 src/revamp/ 為根；套件名稱不解析。
function resolveSpecifier(file, specifier) {
  if (specifier.startsWith('.')) return resolve(dirname(file), specifier)
  if (specifier.startsWith('/')) return join(revampRoot, specifier)
  return null
}

const COLOR_LITERAL = /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/

describe('src/revamp/ 的原始碼規則', () => {
  it('不匯入現行網頁的程式（src/ 底下、src/revamp/ 以外的檔）', async () => {
    const files = await listFiles(revampRoot, ['.js', '.jsx'])
    expect(files.length).toBeGreaterThan(0)
    const violations = []
    for (const file of files) {
      const source = await readFile(file, 'utf8')
      for (const specifier of importSpecifiers(source)) {
        const target = resolveSpecifier(file, specifier)
        if (target && isInside(target, srcRoot) && !isInside(target, revampRoot)) {
          violations.push(`${relative(root, file)} → ${specifier}`)
        }
      }
    }
    expect(violations).toEqual([])
  })

  it('匯入路徑的擷取涵蓋四種寫法（對照組，避免上一項空過）', () => {
    const source = [
      "import a from '../x.js'",
      "import { b,\n  c } from './y.jsx'",
      "import './z.css'",
      "export { d } from '../w.js'",
      "const e = await import('./v.js')",
    ].join('\n')
    expect(importSpecifiers(source).sort()).toEqual(['../w.js', '../x.js', './v.js', './y.jsx', './z.css'])
  })

  it('除了樣式變數檔，程式與樣式檔沒有寫死的色碼（測試檔與 testing/ 不在範圍）', async () => {
    const files = await listFiles(revampRoot, ['.js', '.jsx', '.css'])
    const checked = files.filter(file => file !== tokensFile && !isTestFile(file) && !isInside(file, testingRoot))
    expect(checked.length).toBeGreaterThan(0)
    const violations = []
    for (const file of checked) {
      const source = await readFile(file, 'utf8')
      const declarations = source.replace(/\/\*[\s\S]*?\*\//g, '').trim()
      const isTokenSheet = dirname(file) === dirname(tokensFile) && file.endsWith('-tokens.css') &&
        /^:root\s*\{(?:\s*--ppt-[\w-]+:\s*[^{};]+;)+\s*\}$/.test(declarations)
      const lines = source.split('\n')
      lines.forEach((line, index) => {
        if (!isTokenSheet && COLOR_LITERAL.test(line)) violations.push(`${relative(root, file)}:${index + 1} ${line.trim()}`)
      })
    }
    expect(violations).toEqual([])
  })

  it('色碼的判斷抓得到三種寫法（對照組）', () => {
    for (const sample of ['color: #1F6F9F', 'color:#fff;', 'rgba(0,0,0,.2)', 'rgb(1 2 3)', 'hsl(10 20% 30%)']) {
      expect(COLOR_LITERAL.test(sample), sample).toBe(true)
    }
    for (const sample of ["getElementById('root')", 'var(--ppt-ocean)', 'background: transparent']) {
      expect(COLOR_LITERAL.test(sample), sample).toBe(false)
    }
  })

  it('樣式檔沒有 @font-face、沒有外部 @import、沒有 http 或 https 網址', async () => {
    const files = await listFiles(revampRoot, ['.css'])
    expect(files).toContain(tokensFile)
    for (const file of files) {
      const source = await readFile(file, 'utf8')
      const name = relative(root, file)
      expect(source, `${name} 含 @font-face`).not.toMatch(/@font-face/i)
      expect(source, `${name} 由外部 @import`).not.toMatch(/@import\s+(?:url\()?\s*['"]?(?:https?:)?\/\//i)
      expect(source, `${name} 含 http 網址`).not.toMatch(/https?:\/\//i)
    }
  })
})
