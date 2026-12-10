# CLAUDE.md - Purr Purr Town

## Project Overview

**呼嚕嚕小鎮 (Purr Purr Town)** v4.1.0 — 遊戲化班級經營系統

- 前端是 React 19＋Vite 7＋Tailwind CSS 4 的單頁應用，部署路徑在 GitHub Pages 為 `/purr-purr-town/`。
- 瀏覽器保留班級快取，`server/` 提供老師帳號與班級快照同步。改版操作規格見 `docs/revamp/`。
- 主要使用設備：桌機 24 吋以上並投到電子白板，設計基準 1920×1080；平板與手機只驗能用。
- 授權：CC-BY-NC-SA-4.0。

## Critical Rules

### 1. Code Organization
- Organize by feature/domain (`src/components/`, `src/components/modals/`, `src/utils/`, `src/views/`)
- Keep files focused and manageable
- Extract shared logic to `src/utils/helpers.js` or `src/utils/constants.js`

### 2. Code Style
- Immutability always - never mutate state objects directly, use spread operator
- All dates as `yyyy-MM-dd` string format
- Use existing patterns: `createTransaction()` for bank ops, `normalizeStatus()` for status
- Follow existing Chinese naming conventions in UI labels and comments
- Tailwind CSS 4 utility classes for styling (no separate CSS modules)

### 3. State Management
- `src/views/DashboardView.jsx` 集中管理班級儀表板狀態。
- All child components receive data via props + callback functions
- No Redux, no Context API - pure prop drilling + callbacks
- Use `useMemo` for derived/computed values
- Use `useRef` for values needed inside closures (see `allLogsRef` pattern)

### 4. Data Persistence

- 班級資料變動時由 `src/views/DashboardView.jsx` 自動儲存。`src/utils/helpers.js` 的 `loadClassCache()`／`saveClassCache()` 管理本機快取。LocalStorage 使用 `ppt_cache_class_{classId}` 與 `ppt_local_classes`，另透過 `src/utils/storage.js` 寫入 IndexedDB。
- 設定同步 API 並持有登入權杖時，`src/utils/syncService.js` 與 `server/` 的 Fastify API 同步班級快照，伺服器使用 PostgreSQL。版本衝突由 `src/components/modals/SyncConflictModal.jsx` 交使用者處理。
- Google Apps Script 備份仍有獨立介面，指令碼見 `Code.gs`。改版的操作與讀取規格見 `docs/revamp/`，資料轉換實作以 `server/migration/` 為準。
- 銀行交易一律保留原紀錄，撤銷時標為作廢並新增更正紀錄。

### 5. Security
- No hardcoded secrets in source code
- Verification Token for GAS backup is masked in UI (SettingsModal)
- Validate user inputs at form boundaries

## File Structure

- 前端入口為 `src/main.jsx`，由 `src/App.jsx` 管理登入、選班與班級畫面。畫面、元件、彈窗與工具分別以 `src/views/`、`src/components/`、`src/components/modals/`、`src/utils/` 為準。
- 伺服器實作與測試以 `server/` 為準，改版規格以 `docs/revamp/` 為準。

### Modal Frame (v4.1.0)
```javascript
// 所有彈窗一律用 ModalShell，禁止在個別檔案覆寫寬高
// 寬度三級：S max-w-lg / M max-w-3xl / L max-w-5xl
// 高度：非提示型固定 h-[85dvh] max-h-[48rem]；S 級表單與阻斷提示用 height="auto"
// scroll="shell" 單一內容捲動；scroll="caller" 交給彈窗自管（分頁、雙欄工作區）
// 巢狀確認框用 CompactDialog（高度隨內容），不要用 ModalShell
// overlay prop 放狀態覆蓋層（如課堂法寶「時間到」），它是面板直接子層不隨內容捲動
// body 捲動鎖定、Esc 關閉、焦點移入與歸還統一由 useDialogChrome 處理，個別彈窗不要再寫
// 定案來源：~/TriclawKM/system/三喵會議/呼嚕嚕小鎮-彈窗尺寸與版面一致性-三喵會議-20260818.md
```

## Key Patterns

### Currency System (Three-Tier)
```javascript
// Points (base) → Fish (rate:100) → Cookie (rate:1000)
// Use resolveCurrency(), formatCurrency(), toPoints() from helpers.js
// All prices stored as { price, priceUnit }, converted to points for comparison

// v3.9.0: totalEarned — 總獲取累計點數（排除商店消費）
// bank: { balance, totalEarned, transactions: [] }
// createTransaction(bank, amount, reason, { excludeFromTotal }) — 商店消費傳 excludeFromTotal:true
// calcTotalEarnedFromTransactions(transactions) — 從既有交易遷移回算
// ensureStudentBank() 自動遷移：若 totalEarned 不存在則從 transactions 回算
```

### Banking Transactions
```javascript
// Always use createTransaction(bank, amount, reason)
// Returns: { id, date, amount, reason, balance }
// To undo: mark voided:true + append correction transaction
// NEVER delete transaction records
```

### Home Schooling / Inactive Student (v3.7.1)
```javascript
// student.inactive: boolean (optional, default absent = active)
// isActiveStudent(student) → !student?.inactive
// activeStudents = students.filter(isActiveStudent) used for all counts/stats
// Inactive students: excluded from squads, tasks, completion rates, seating chart
// Still visible in SquadGrid (muted section), PassportModal (toggle in edit tab)
```

### Seating Chart (v3.7.0)
```javascript
// Data in settings.seatingChart: { rows, cols, grid, objects, perspective }
// grid: { "row_col": studentId }, objects: { "row_col": "blackboard"|"podium"|"door"|"window" }
// Uses @dnd-kit for drag-and-drop, local state with save-on-close pattern
// seatingUtils.js: placeStudent, swapCells, removeFromCell, resizeGrid, getUnassignedStudents
// v3.7.1: Excel export uses ExcelJS (styled cells, colors, row heights)
```

### Job Categories (v3.7.0)
```javascript
// jobs[].category: 'cadre' | 'cleaning' | 'other' (backward-compatible: defaults to 'other')
// JOB_CATEGORIES constant defines labels and colors
// Quick Assign Mode: click job → click students for instant assignment
// Export: exportJobsToExcel() generates multi-sheet xlsx by category
```

### Task Automation (v3.6.0 toggleStatus)
```javascript
// Three-phase process:
// Phase 1: UNDO old status effects (revoke penalties/bonuses)
// Phase 2: UPDATE status in allLogs
// Phase 3: APPLY new effects (setTimeout for closure safety via allLogsRef)
```

### Avatar System
```javascript
// Seed format: 's_{classSeed}_{studentNumber}'
// getAvatarMeta(seed) → { emoji, color }
// Deterministic: same seed always produces same avatar
```

## CSS Theme Variables
```css
--color-primary:      #A8D8B9  /* Mint green */
--color-primary-dark:  #7BC496
--color-warning:       #FFADAD  /* Pink */
--color-accent:        #FFD6A5  /* Apricot */
--color-text:          #5D5D5D
--color-bg:            #fdfbf7  /* Off-white */
```

## Environment & Build

```bash
npm run dev        # 開發伺服器
npm test           # vitest
npm run lint       # ESLint（0 warning 才算過）
npm run build      # 正式建置
npm run deploy     # 推到 GitHub Pages，屬於 deploy，要有 Kevin 的授權才執行
```

- Vite config injects `__APP_VERSION__` globally
- Base path: `/purr-purr-town/`
- Tailwind 4 CSS-first config (no tailwind.config.js)

## 驗證指令

- `npm test`（vitest）、`npm run lint`、`npm run build`；伺服器端測試在 `server/`。

## Git Workflow

- Commit 訊息用繁體中文，格式 `{type}({scope}): {description}`；type 用 `feat`、`fix`、`refactor`、`docs`、`test`、`chore`、`merge`。標題不寫客戶名。
- Review changes before committing
- Keep commits focused and atomic
