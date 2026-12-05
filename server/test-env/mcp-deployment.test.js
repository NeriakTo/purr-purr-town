import { readFile } from 'node:fs/promises'
import { load } from 'js-yaml'
import { expect, test } from 'vitest'

async function read(site, name) {
  return readFile(new URL('../../deploy/' + site + '/' + name, import.meta.url), 'utf8')
}

test.each(['test-env', 'production'])('%s MCP 覆寫只設定 api 私用 IP 與埠', async (site) => {
  const base = load(await read(site, 'compose.yaml'))
  const overlay = load(await read(site, 'compose.mcp.yaml'))
  expect(base.services.api.networks).toEqual(['backend'])
  expect(base.services.api).not.toHaveProperty('ports')
  expect(base.networks.backend.internal).toBe(true)
  expect(overlay).toEqual({
    services: {
      api: {
        networks: { backend: { ipv4_address: '${PPT_V2_MCP_HOST:?set the private MCP IP}' } },
        environment: {
          PPT_V2_MCP_HOST: '${PPT_V2_MCP_HOST:?set the private MCP IP}',
          PPT_V2_MCP_PORT: '${PPT_V2_MCP_PORT:?set the private MCP port}',
        },
      },
    },
  })
  expect(await read(site, 'web.conf')).not.toMatch(/\/mcp\b|proxy_pass/)
})

test.each(['test-env', 'production'])('%s 說明包含固定 IP、啟停與權杖操作', async (site) => {
  const docs = await read(site, 'README.md')
  expect(docs).toMatch(/\.250/)
  expect(docs).toMatch(/docker compose -f compose\.yaml -f compose\.mcp\.yaml up -d --no-deps --force-recreate api/)
  expect(docs).toContain('啟用後檢查 `api` 容器日誌沒有 `MCP_LISTEN_FAILED`，再用不帶權杖的請求確認回 `401`。')
  expect(docs).toMatch(/docker compose -f compose\.yaml up -d --no-deps --force-recreate api/)
  expect(docs).toMatch(/token-cli\.js/)
  expect(docs).toMatch(/mcp_token issue[\s\S]*mcp_token revoke/)
  expect(docs).toMatch(/Kevin 核准/)
})
