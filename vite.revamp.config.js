import process from 'node:process'
import { basename, posix } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { version } from './package.json'
import { BASE_PATH_ENV, resolveBasePath } from './config/base-path.js'
import { BACKEND_ORIGIN_ENV, GAS_URL_ENV, resolveBackendOrigin, resolveGasUrl } from './config/revamp-endpoints.js'

// 新版網頁的獨立入口：src/revamp/index.html。現行網頁仍用 vite.config.js，兩邊互不影響。
// --mode test 的建置才帶只供測試的操作入口，產物放 dist-revamp-test/；
// 其他模式（正式建置）不含，產物放 dist-revamp/。兩者都不進 dist/，npm run deploy 不會發佈。
// 網址路徑與現行網頁相同規則：PPT_BASE_PATH 未設時是 /purr-purr-town/。
const fromRepo = path => fileURLToPath(new URL(path, import.meta.url))

function resolveDeferredModuleUrls() {
  return {
    name: 'ppt-resolve-deferred-module-urls',
    apply: 'build',
    renderChunk(code, chunk, _options, { chunks }) {
      const deferredUrl = /\bimport\.meta\.resolve\(\s*(['"])\.\/([^/'"]+)\1\s*\)/g
      if (!code.match(deferredUrl)) return null

      // Rollup 已決定分塊。用同一次建置的動態匯入目標及雜湊，保留原本的 Vite 匯入和樣式預載。
      const imports = chunk.dynamicImports.map(file => chunks[file])
      return code.replace(deferredUrl, (_match, _quote, source) => {
        const targets = imports.filter(target => target?.facadeModuleId && basename(target.facadeModuleId) === source)
        if (targets.length !== 1) this.error(`找不到唯一的延後載入檔：${source}`)
        const path = posix.relative(posix.dirname(chunk.fileName), targets[0].fileName)
        return `new URL(${JSON.stringify(path.startsWith('../') ? path : './' + path)}, import.meta.url).href`
      })
    },
  }
}

export default defineConfig(({ mode }) => ({
  root: fromRepo('./src/revamp/'),
  base: resolveBasePath(process.env[BASE_PATH_ENV]),
  // 兩種模式分開快取，同時或先後建置不會互相干擾；也不與現行網頁的 node_modules/.vite/ 共用。
  cacheDir: fromRepo(mode === 'test' ? './node_modules/.vite-revamp-test/' : './node_modules/.vite-revamp/'),
  plugins: [react(), tailwindcss(), resolveDeferredModuleUrls()],
  define: {
    __APP_VERSION__: JSON.stringify(version),
    __PPT_TEST_HOOKS__: JSON.stringify(mode === 'test'),
    __PPT_BACKEND_ORIGIN__: JSON.stringify(resolveBackendOrigin(process.env[BACKEND_ORIGIN_ENV])),
    __PPT_GAS_URL__: JSON.stringify(resolveGasUrl(process.env[GAS_URL_ENV])),
  },
  build: {
    outDir: fromRepo(mode === 'test' ? './dist-revamp-test/' : './dist-revamp/'),
    emptyOutDir: true,
  },
  server: { host: '127.0.0.1' },
  preview: { host: '127.0.0.1', strictPort: true },
}))
