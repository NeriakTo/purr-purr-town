# 正式站私用 MCP

從部署主機的 `deploy/production/` 執行。先確認 API 映像含 MCP 程式，資料庫已有 `ppt_agent.comments`、兩支 `mcp_*` 讀取函式與 `ppt_web_state.mcp_tokens`。已完成初始化的資料庫會略過 setup 安裝步驟，需先依該站的資料庫升級流程套用本版 SQL。

在 `backend` 的實際子網選可用的固定 IP。以 `172.31.210.0/24` 為例，可選尾端的 `.250` 並查核目前的 Docker 位址配發，避開動態容器與既有固定 IP。將範例位址換成所選地址，私用埠需與網站 API 埠不同。

```sh
export PPT_V2_MCP_HOST=172.31.210.250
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
