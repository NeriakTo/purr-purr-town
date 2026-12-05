# 呼嚕嚕小鎮改版測試環境

Compose 專案 `purrtown-test` 使用獨立的 PostgreSQL 16 與具名資料卷。資料庫、API 與靜態站都只聽容器網路。專用通道在同一測試子網域將 `/api/v2/` 送往 API、其他 `/api` 路徑回 404，網頁交給 `web`。外部瀏覽器使用 `/?demo=1` 開啟本機假名示範班，知道網址的人可開啟此畫面。測試 API 仍須登入，`web` 回應帶有 `X-Robots-Tag: noindex, nofollow`。

## 準備秘密檔

以下指令從倉庫根目錄開始。以部署使用者建檔，讓容器透過同一個群組唯讀存取所需檔案。若用不同的部署群組，先把檔案與目錄切換到該群組，再把 `PPT_TEST_SECRETS_GID` 設成對應的數字 GID。

```sh
cd deploy/test-env
umask 077
mkdir -p secrets
chmod 750 secrets
export PPT_TEST_SECRETS_GID="$(id -g)"

for secret_name in postgres-password web-password demo-teacher-password; do
  if [ ! -s "secrets/$secret_name" ]; then
    openssl rand -hex 24 > "secrets/$secret_name"
  fi
done

if [ ! -s secrets/setup-admin-url ]; then
  {
    printf 'postgresql://postgres:'
    tr -d '\r\n' < secrets/postgres-password
    printf '@db:%s/postgres\n' "${PPT_TEST_DB_PORT:-5432}"
  } > secrets/setup-admin-url
fi

chmod 640 secrets/postgres-password secrets/setup-admin-url \
  secrets/web-password secrets/demo-teacher-password
```

| `secrets/` 下的檔案 | 用途 |
| --- | --- |
| `postgres-password` | PostgreSQL 第一次初始化時的管理帳號密碼。 |
| `setup-admin-url` | setup 和 status 的管理連線字串，連到服務 `db` 的 `postgres` 庫。使用與 `postgres-password` 相同的密碼。若改用自備密碼，先做 URI 百分比編碼。 |
| `web-password` | setup 用它設定 `ppt_web` 登入。API 啟動時讀同一檔案，在程序內組裝連線字串。 |
| `demo-teacher-password` | setup 用 bcrypt 成本 10 保存示範老師的雜湊，smoke 用原密碼登入。檔案最多 72 個密碼位元組，結尾換行會移除。 |
| `cloudflared-config.yml` | 從通道範本複製的實際設定，唯讀掛載。 |
| `tunnel-credentials.json` | 專用的本地管理通道憑證 JSON，唯讀掛載供 cloudflared 讀取。 |

Compose 從目前 shell 讀取非秘密設定。設定好下列覆寫值再建映像與建庫，每次執行 Compose 時沿用相同設定。

- `PPT_TEST_DB_NAME` 預設 `ppt_test`。透過 Compose 設定時使用小寫英數字及底線。
- `PPT_TEST_DB_PORT` 預設 `5432`。變更時一併更新 `setup-admin-url` 裡的埠。
- `PPT_TEST_API_PORT` 預設 `3011`。變更時一併更新實際通道設定的上游與本機 smoke 的網址。
- `PPT_TEST_SUBNET` 與 `PPT_TEST_TUNNEL_IP` 預設 `172.31.209.0/24` 與 `172.31.209.10`。若子網段與既有網路重疊，一起更換兩值。API 只信任指定的通道位址。
- `PPT_TEST_DEMO_TEACHER_ID` 與 `PPT_TEST_DEMO_TEACHER_NAME` 都預設 `demo-teacher`。重跑時沿用同一個老師 ID。`PPT_TEST_ALLOWED_ORIGINS` 只填當次測試站同源，包含 scheme、host、必要時加 port，末尾不加斜線。
- `PPT_TEST_POSTGRES_IMAGE`、`PPT_TEST_NODE_IMAGE`、`PPT_TEST_CLOUDFLARED_IMAGE` 和 `PPT_TEST_API_IMAGE` 可覆寫映像參照。保留 PostgreSQL 16 Debian 版、Node 22 Debian slim 版與固定的 cloudflared 版本。
- `PPT_TEST_WEB_IMAGE` 為對應網頁封存的不可變映像標籤。每次更新用新的標籤。Nginx 基礎映像版本固定於 `Dockerfile.web`，`web` 記憶體上限為 64 MiB。

## 全新隔離資料庫

使用由提交 `11a5f53` 建立的同一份 API／setup 映像，將 `PPT_TEST_API_IMAGE` 指向已載入的映像。從 `deploy/test-env/` 執行，setup 成功退出後再啟動 API。既有測試站換網頁時，直接看「打包並更新網頁」。

```sh
docker compose --profile setup run --rm setup
docker compose up -d --no-build db api
```

setup 依序建立角色、建庫、安裝舊表與兩套新版 SQL、設定授權與登入、實際驗證語系和權限，最後才寫入示範老師。成功時結束碼為 0。失敗時依畫面上的步驟與錯誤碼排查。

`db`、`api`、`tunnel`、`web` 都設有 `restart: unless-stopped`，主機重開後會自動啟動，但用 `docker compose stop` 手動停止的服務會保持停止。
setup 失敗時請查看容器紀錄，`SETUP_ARGUMENTS_INVALID` 代表參數錯誤，`SETUP_FAILED` 代表設定步驟以外的非預期錯誤。

先從同一個 Compose 網路跑完整冒煙測試。一次性容器會依序印出 11 個步驟的結果。

```sh
docker compose --profile setup run --rm --no-deps --entrypoint node \
  -e "PPT_SMOKE_BASE_URL=http://api:${PPT_TEST_API_PORT:-3011}" \
  -e "PPT_SMOKE_TEACHER_NAME=${PPT_TEST_DEMO_TEACHER_NAME:-demo-teacher}" \
  -e PPT_SMOKE_PASSWORD_FILE=/run/secrets/demo_teacher_password \
  setup test-env/smoke.js
```

## 私用 MCP

從部署主機的 `deploy/test-env/` 執行。先確認 API 映像含 MCP 程式，資料庫已有 `ppt_agent.comments`、兩支 `mcp_*` 讀取函式與 `ppt_web_state.mcp_tokens`。已完成初始化的資料庫會略過 setup 安裝步驟，需先依該站的資料庫升級流程套用本版 SQL。

在 `backend` 的實際子網選可用的固定 IP。以 `172.31.209.0/24` 為例，可選尾端的 `.250` 並查核目前的 Docker 位址配發，避開動態容器與既有固定 IP。將範例位址換成所選地址，私用埠需與網站 API 埠不同。

```sh
export PPT_V2_MCP_HOST=172.31.209.250
export PPT_V2_MCP_PORT=3012
docker compose -f compose.yaml -f compose.mcp.yaml up -d --no-deps --force-recreate api
```

啟用後檢查 `api` 容器日誌沒有 `MCP_LISTEN_FAILED`，再用不帶權杖的請求確認回 `401`。
從小野所在主機對 `http://<api 固定 IP>:<私用埠>/mcp` 送出上述 POST，重建 `api` 後再測一次。從公開入口測試 `/mcp` 及其子路徑，確認無法連到 MCP。小野使用 Streamable HTTP 直連私用網址。

停用時移除覆寫檔的參數，用原本的 Compose 重建 `api`。

```sh
docker compose -f compose.yaml up -d --no-deps --force-recreate api
```

由主控在 Kevin 核准後發放權杖。部署主機可用下列指令在既有 `api` 容器內執行 `token-cli.js`，沿用 `ppt_web` 連線設定。將班級編號及權杖 UUID 換成實際值。`issue` 會在標準輸出印一次原文，`list` 可查 UUID。

```sh
mcp_token() {
  docker compose exec -T api node --input-type=module -e '
    import { spawnSync } from "node:child_process"
    import { buildDatabaseUrl } from "./test-env/start-api.js"
    import { readSecret } from "./test-env/secrets.js"
    const password = await readSecret("PPT_V2_DATABASE_PASSWORD_FILE")
    const url = buildDatabaseUrl(process.env.PPT_V2_DATABASE_URL_NO_PASSWORD, password)
    const cli = spawnSync(process.execPath, ["v2/mcp/token-cli.js", ...process.argv.slice(1)], {
      stdio: "inherit", env: { ...process.env, PPT_V2_DATABASE_URL: url },
    })
    process.exitCode = cli.status ?? 1
' -- "$@"
}
mcp_token issue --label 小野 --class 班級編號 --expires-days 7
mcp_token list
mcp_token revoke 權杖UUID
```

## 打包並更新網頁

從乾淨的前端提交建置。先將範例來源替換成要給瀏覽器使用的 HTTPS origin，確認同一來源已經是現行 API 容器唯一的允許來源。以下檢查在部署主機的 `deploy/test-env/` 執行，成功時退出碼為 0。

```sh
export PPT_TEST_ALLOWED_ORIGINS=https://ppt-test.example.com
docker compose exec -T api node -e \
  'process.exit(Number(process.env.PPT_V2_ALLOWED_ORIGINS !== process.argv[1]))' "$PPT_TEST_ALLOWED_ORIGINS"
```

若來源檢查失敗，先停在部署前，確認 API 容器起始設定及調整時段。Compose 的環境變數更新只會在容器重新建立時生效。

建置指令從倉庫根目錄執行，最後一參數須是尚不存在的目錄。`test` 使用與 `build:revamp:test` 相同的 Vite 模式。獨立核對正式產物隔離時，用 `production` 和另一個新目錄。

```sh
node deploy/test-env/build-web.js test https://ppt-test.example.com ./web-release.local
tar -tzf ./web-release.local/web-dist.tar.gz
cat ./web-release.local/dist/version.json
```

建置會固定根路徑及同源 API，並拒絕繼承的異源 `PPT_BACKEND_ORIGIN` 或非空 `PPT_GAS_URL`。`web-dist.tar.gz` 只含可解開為 `dist/` 的靜態檔。`version.json` 記錄前端提交、建置模式、所配 API 版本與 SHA-256。SHA-256 的輸入依相對路徑排序，每個檔案貢獻一行 `<檔案的 SHA-256>  <相對路徑>\n`，版本檔自身不納入。保留封存、版本檔與映像標籤供核對及回退。

部署時攜帶 `deploy/test-env/` 內受版本控制的部署檔與 `web-dist.tar.gz`，保留上一版封存及實際通道設定。使用既有專用通道的憑證和 DNS，將通道範本的 `<TUNNEL_ID>` 及所有 `ppt-test.example.com` 替換為此站的設定，再核對 API 上游埠。只重建 `web` 與 `tunnel`，以同一份 API 映像與資料卷繼續服務。

從部署主機的 `deploy/test-env/` 執行。先移開上一版 `dist/`，將新封存解開到與 `Dockerfile.web` 同層。`-p` 保留封存內靜態檔的讀取權限。

```sh
export PPT_TEST_WEB_IMAGE="purrtown-test-web:${PPT_WEB_REVISION:?請設定版本檔的 revision}"
tar -xpzf "${PPT_WEB_ARCHIVE:?請指定本次網頁封存}" -C .
docker compose build web
docker compose run --rm --no-deps web nginx -t
docker compose up -d --no-deps web
docker compose up -d --no-deps --force-recreate tunnel
```

更新後查 `/version.json` 與封存對照，依 `/?demo=1` 走地圖、進工作畫面、返回地圖。`/` 與網頁深層路徑應回 200，`/api`、`/api/v1/`、未知 `/api/v2/` 端點與缺失資產應回 404。HTML 和版本檔禁止快取，帶內容雜湊的有效資產可長效快取。瀏覽器 CSP 的 `connect-src` 限同源。

## 新版 API 冒煙與回退

從可連到測試站的機器以 Node 22 執行。將網址換成測試站 HTTPS 網址，密碼檔的路徑指向執行機器上的示範老師秘密檔。下例從 `deploy/test-env/` 執行。

```sh
PPT_SMOKE_BASE_URL=https://ppt-test.example.com \
PPT_SMOKE_TEACHER_NAME="${PPT_TEST_DEMO_TEACHER_NAME:-demo-teacher}" \
PPT_SMOKE_PASSWORD_FILE=secrets/demo-teacher-password \
node ../../server/test-env/smoke.js
```

另確認登入請求帶自訂 `X-Forwarded-For` 時，API 仍使用 Cloudflare 提供的來源位址計算登入桶。部署前後各核對一次既有同步服務的 PID 與健康檢查、共用通道設定雜湊與啟動時間、正式叢集的庫與角色清單。

遇到靜態資產、網頁路由、來源隔離或 API 冒煙驗收失敗，恢復上一份通道設定及網頁映像標籤，並執行 `docker compose up -d --no-deps web` 與 `docker compose up -d --no-deps --force-recreate tunnel`。首次回退只恢復 API-only 通道設定並重建 `tunnel`，確認 `/` 重回 404 後停止 `web`。每次核對 `/api/v1/` 仍為 404、原假班可讀、API 冒煙通過及資料卷識別一致。換版與回退沿用原資料卷。

## 本機容器驗收

`compose.acceptance.yaml` 提供獨立的 loopback 入口代理，驗收專案只啟動 `db`、`api`、`web`、`entry`。請先建立專用的可丟棄 Compose 專案與假秘密檔，從 `11a5f53` 準備 API 映像，並以 `http://127.0.0.1:4181` 建置前端。更換本機埠時一併更新建置來源和 `PPT_TEST_ALLOWED_ORIGINS`。本機入口的 API 上游固定為 `3011`，來源位址沿用範本的代理信任設定。

在倉庫根目錄執行下面的瀏覽器驗收。`web` 驗正常點擊、深層重新整理、標頭、資產和同步的失敗行為。`api` 在獨立的 Chromium context 經同源跑完整冒煙，將本次唯一假班的識別資料寫入指定的新檔案。

```sh
origin=http://127.0.0.1:4181
node server/test-env/web-acceptance.js web "$origin"
PPT_SMOKE_PASSWORD_FILE="${PPT_LOCAL_PASSWORD_FILE:?請指定本次假密碼檔}" \
  node server/test-env/web-acceptance.js api "$origin" "${PPT_LOCAL_MARKER_FILE:?請指定新的假班紀錄路徑}"
```

## 查看狀態與重跑

```sh
docker compose --profile setup run --rm setup status \
  --database "${PPT_TEST_DB_NAME:-ppt_test}"
```

輸出三行數字，依序為 `ppt_web_state.login_buckets` 列數、`ppt_web_state.device_markers` 列數、資料庫大小（位元組）。

重跑 `docker compose --profile setup run --rm setup` 會保留既有資料。第 4 步在同一交易內安裝兩套新版 SQL，最後寫入 `ppt_web_state` schema 註解。下次見到三個 schema 及相同註解才略過安裝。既有 schema 缺少標記時會停在第 4 步。標記代表整批安裝曾提交，無法查出之後手動刪除的個別物件，也不會套用之後的版本變更。

重跑時角色設定會短暫收回 `ppt_web` 的登入能力。若要改 `web-password`，先停止 API，更新檔案、重跑 setup，再用 `docker compose up -d --force-recreate api` 建立新容器並讀取檔案。修改 `postgres-password` 檔只會影響全新資料卷的初始化。既有卷若需輪替管理密碼，須同步變更 PostgreSQL 裡的管理密碼及管理連線檔。

每次 smoke 都會留下新的 `smoke-` 假班及操作紀錄，供驗收查看。

## 停用與範圍

保留資料可以用 `docker compose stop`。確定可清空這套測試資料時，執行 `docker compose down -v` 刪除專案容器、網路與資料卷。完整撤除時，再移除測試子網域的 DNS 記錄、專用通道與這套部署的秘密檔。

此測試站使用新版 API、假資料與測試建置。正式同步服務與正式資料庫使用各自既有的部署。
