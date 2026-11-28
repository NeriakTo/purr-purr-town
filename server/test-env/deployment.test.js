import { readFile } from 'node:fs/promises'
import { load } from 'js-yaml'
import pg from 'pg'
import { expect, test } from 'vitest'
import { buildDatabaseUrl } from './start-api.js'

const deployment = new URL('../../deploy/test-env/', import.meta.url)

async function readYaml(name) {
  return load(await readFile(new URL(name, deployment), 'utf8'))
}

function defaultValues(value) {
  return value.replace(/\$\{[A-Z0-9_]+:-([^}]*)\}/g, '$1')
}

test('部署範本限制主機埠、秘密值、通道路由與映像標籤', async () => {
  const compose = await readYaml('compose.yaml')
  const tunnel = await readYaml('cloudflared-config.example.yml')
  const dockerfile = await readFile(new URL('Dockerfile', deployment), 'utf8')
  expect(compose.name).toBe('purrtown-test')
  expect(Object.keys(compose.services).sort()).toEqual(['api', 'db', 'setup', 'tunnel', 'web'])
  for (const service of Object.values(compose.services)) {
    expect(service.ports ?? []).toEqual([])
    expect(service.network_mode).not.toBe('host')
    expect(defaultValues(service.image)).toMatch(/:[^/:]+$/)
    expect(defaultValues(service.image)).not.toMatch(/:latest$/i)
    for (const [key, value] of Object.entries(service.environment ?? {})) {
      if (key.includes('PASSWORD')) {
        if (key.endsWith('_FILE')) expect(value).toMatch(/^\/run\/secrets\/[a-z_]+$/)
        else expect(key).toBe('PPT_V2_DATABASE_URL_NO_PASSWORD')
      }
      expect(String(value)).not.toMatch(/:\/{2}.*@/)
    }
  }
  expect(dockerfile).toMatch(/^ARG NODE_IMAGE=node:22-[\w-]+-slim$/m)
  expect(dockerfile).not.toMatch(/:latest\b/i)
  expect(tunnel.ingress).toEqual([
    { hostname: 'ppt-test.example.com', path: '^/api/v2/', service: 'http://api:3011' },
    { hostname: 'ppt-test.example.com', path: '^/api(/|$)', service: 'http_status:404' },
    { hostname: 'ppt-test.example.com', service: 'http://web:8080' },
    { service: 'http_status:404' },
  ])
  const { api, setup, tunnel: tunnelService } = compose.services
  expect(setup.image).toBe(api.image)
  expect(setup.profiles).toEqual(['setup'])
  expect(compose.networks.backend.internal).toBe(true)
  expect(tunnelService.networks).toHaveProperty('egress')
  expect(api.environment.PPT_V2_TRUST_PROXY).toBe(tunnelService.networks.backend.ipv4_address)
  const value = defaultValues(api.environment.PPT_V2_DATABASE_URL_NO_PASSWORD)
  const testPassword = ['@', '/', '%'].join('')
  const { connectionParameters } = new pg.Client({ connectionString: buildDatabaseUrl(value, testPassword) })
  expect(connectionParameters).toMatchObject({ host: 'db', user: 'ppt_web', database: 'ppt_test', password: testPassword })
})

test('常駐服務設定自動重啟，一次性 setup 無重啟設定', async () => {
  const { services } = await readYaml('compose.yaml')
  for (const name of ['db', 'api', 'tunnel']) {
    expect(services[name], name).toHaveProperty('restart', 'unless-stopped')
  }
  expect(services.setup).not.toHaveProperty('restart')
})

test('專用通道只轉送同一主機名稱的新版 API 與網頁', async () => {
  const { ingress } = await readYaml('cloudflared-config.example.yml')
  const match = (hostname, path) => ingress.find(rule =>
    (!rule.hostname || rule.hostname === hostname) && (!rule.path || new RegExp(rule.path).test(path)),
  )?.service
  const hostname = ingress[0].hostname
  expect(match(hostname, '/api/v2/auth/login')).toBe('http://api:3011')
  for (const path of ['/api', '/api/', '/api/v1/', '/api/v2', '/api/v20/read']) {
    expect(match(hostname, path), path).toBe('http_status:404')
  }
  for (const path of ['/', '/preview/example/deep/', '/assets/index-hash.js', '/apiculture']) {
    expect(match(hostname, path), path).toBe('http://web:8080')
  }
  for (const path of ['/', '/api/v2/auth/login']) expect(match('unknown.example', path)).toBe('http_status:404')
})

test('靜態網頁只接內部網路，本機覆寫只發布入口代理的 loopback 埠', async () => {
  const { services } = await readYaml('compose.yaml')
  const { services: local } = await readYaml('compose.acceptance.yaml')
  expect(services.web).toMatchObject({
    restart: 'unless-stopped', mem_limit: '64m', networks: ['backend'],
    build: { context: '.', dockerfile: 'Dockerfile.web' },
  })
  expect(services.web.secrets).toBeUndefined()
  expect(services.web.volumes).toBeUndefined()
  expect(Object.keys(local).sort()).toEqual(['entry', 'tunnel'])
  expect(local.tunnel).toEqual({ profiles: ['tunnel'] })
  expect(local.entry.depends_on).toEqual(['api', 'web'])
  expect(defaultValues(local.entry.ports[0])).toBe('127.0.0.1:4181:8080')
  expect(local.entry.ports).toHaveLength(1)
  expect(local.entry.networks.backend.ipv4_address).toBe(services.api.environment.PPT_V2_TRUST_PROXY)
  expect(services.api.environment.PPT_V2_ALLOWED_ORIGINS).toBe('${PPT_TEST_ALLOWED_ORIGINS:-}')
})

test('靜態站宣告自身來源 CSP、禁止索引及快取規則', async () => {
  const read = name => readFile(new URL(name, deployment), 'utf8')
  const [config, dockerfile, context] = await Promise.all([
    read('web.conf'), read('Dockerfile.web'), read('Dockerfile.web.dockerignore'),
  ])
  expect(dockerfile).toMatch(/^FROM nginx:\d+\.\d+\.\d+-alpine$/m)
  expect(context.trim().split('\n')).toEqual([
    '**', '!web.conf', '!dist/', 'dist/**', '!dist/index.html', '!dist/version.json',
    '!dist/assets/', 'dist/assets/**',
    '!dist/assets/*.css', '!dist/assets/*.js', '!dist/assets/*.png', '!dist/assets/*.svg', '!dist/assets/*.webp',
  ])
  const csp = config.match(/add_header Content-Security-Policy "([^"]+)" always;/)?.[1]
  expect(csp?.split(';').map(value => value.trim())).toContain("connect-src 'self'")
  expect(config).toContain('add_header X-Robots-Tag "noindex, nofollow" always;')
  expect(config).toContain('default "no-store";')
  expect(config).toContain('add_header Cache-Control $web_cache_control always;')
  expect(config).toContain('location ^~ /assets/ { try_files $uri =404; }')
  expect(config).toContain('try_files $uri /index.html;')
})
