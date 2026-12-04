import { readFile, realpath } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { load } from 'js-yaml'
import { expect, test } from 'vitest'

const production = new URL('../../deploy/production/', import.meta.url)
const testSite = new URL('../../deploy/test-env/', import.meta.url)
const read = (name, directory = production) => readFile(new URL(name, directory), 'utf8')

test('正式組合隔離資源、秘密與通道，並要求全部主機專屬設定', async () => {
  const raw = await read('compose.yaml')
  const { name, services, volumes, networks, secrets } = load(raw)
  const { api, db, setup, tunnel, web } = services
  expect(name).toBe('purrtown-prod')
  expect(Object.keys(services).sort()).toEqual(['api', 'db', 'setup', 'tunnel', 'web'])
  expect(Object.keys(volumes)).toEqual(['db_data'])
  expect(volumes.db_data).toBeNull()
  expect(networks.backend.internal).toBe(true)
  expect(networks.egress).toEqual({})
  expect(raw).not.toMatch(/purrtown-test|ppt_test|PPT_TEST_|LEGACY_|WALLE_|PPT_DEMO_|demo-teacher-password|172\.31\./)
  for (const service of Object.values(services)) {
    expect(service.ports).toBeUndefined()
    expect(service.network_mode).toBeUndefined()
  }
  expect([...raw.matchAll(/\$\{([A-Z0-9_]+):\?([^}]+)\}/g)].map(([, key]) => key)
    .filter((key, index, keys) => keys.indexOf(key) === index).sort()).toEqual([
    'PPT_PROD_API_IMAGE', 'PPT_PROD_CLOUDFLARED_IMAGE', 'PPT_PROD_HOSTNAME', 'PPT_PROD_NODE_IMAGE',
    'PPT_PROD_POSTGRES_IMAGE', 'PPT_PROD_SECRETS_GID', 'PPT_PROD_SUBNET', 'PPT_PROD_TUNNEL_IP', 'PPT_PROD_WEB_IMAGE',
  ])
  expect(raw).not.toMatch(/\$\{[A-Z0-9_]+(?:\}|:(?!\?))/)
  expect(db.volumes).toEqual(['db_data:/var/lib/postgresql/data'])
  expect(db.secrets).toEqual(['postgres_password'])
  expect(api.build).toMatchObject({ context: '../..', dockerfile: 'deploy/test-env/Dockerfile' })
  expect(api.environment).toEqual({
    PPT_V2_HOST: '0.0.0.0',
    PPT_V2_PORT: '3011',
    PPT_V2_TRUST_PROXY: tunnel.networks.backend.ipv4_address,
    PPT_V2_ALLOWED_ORIGINS: expect.stringMatching(/^https:\/\/\$\{PPT_PROD_HOSTNAME:\?[^}]+\}$/),
    PPT_V2_DATABASE_PASSWORD_FILE: '/run/secrets/web_password',
    PPT_V2_DATABASE_URL_NO_PASSWORD: 'postgresql://db:5432/ppt_prod?user=ppt_web',
    PPT_V2_RELAY_KEY_FILE: '/run/secrets/relay_key',
  })
  expect(api.secrets).toEqual(['web_password', 'relay_key'])
  expect(setup.image).toBe(api.image)
  expect(setup.profiles).toEqual(['setup'])
  expect(setup.command).toEqual(['--database', 'ppt_prod', '--skip-demo-teacher'])
  expect(setup.secrets).toEqual(['setup_admin_url', 'web_password'])
  expect(setup.environment).toEqual({
    PPT_SETUP_ADMIN_URL_FILE: '/run/secrets/setup_admin_url',
    PPT_WEB_PASSWORD_FILE: '/run/secrets/web_password',
  })
  expect(setup.restart).toBeUndefined()
  expect(tunnel.profiles).toEqual(['publication'])
  expect(tunnel.secrets).toEqual(['tunnel_credentials'])
  expect(tunnel.volumes[0]).toMatchObject({ read_only: true, bind: { create_host_path: false } })
  expect(tunnel.networks).toHaveProperty('egress')
  expect(web).toMatchObject({ user: 'nginx', build: { context: '.', dockerfile: 'Dockerfile.web' } })
  expect(web.secrets).toBeUndefined()
  expect(Object.keys(secrets).sort()).toEqual([
    'postgres_password', 'relay_key', 'setup_admin_url', 'tunnel_credentials', 'web_password',
  ])
  for (const { file } of Object.values(secrets)) expect(file).toMatch(/^\.\/secrets\/[\w.-]+$/)
  for (const [service, limit] of [[db, '768m'], [api, '384m'], [web, '64m'], [tunnel, '128m']]) {
    expect(service).toMatchObject({ restart: 'unless-stopped', mem_limit: limit })
  }
  for (const service of [db, api, web, setup]) expect(service.networks).toEqual(['backend'])
})

test('正式網頁服務掛載 /run 與 /var/cache/nginx 暫存空間', async () => {
  const { services: { web } } = load(await read('compose.yaml'))
  expect(web.tmpfs).toEqual(expect.arrayContaining(['/run:mode=1777', '/var/cache/nginx:mode=1777']))
})

test('正式網頁 Dockerfile 位於建置範圍內且忽略規則只放行網頁檔', async () => {
  const { services: { web } } = load(await read('compose.yaml'))
  const context = await realpath(resolve(fileURLToPath(production), web.build.context))
  const dockerfile = resolve(context, web.build.dockerfile)
  const pathInContext = relative(context, await realpath(dockerfile))
  expect(pathInContext).toBeTruthy()
  expect(isAbsolute(pathInContext)).toBe(false)
  expect(pathInContext.split(sep)[0]).not.toBe('..')
  expect((await readFile(`${dockerfile}.dockerignore`, 'utf8')).trimEnd().split('\n')).toEqual([
    '**',
    '!web.conf',
    '!dist/',
    'dist/**',
    '!dist/index.html',
    '!dist/version.json',
    '!dist/assets/',
    'dist/assets/**',
    '!dist/assets/*.css',
    '!dist/assets/*.js',
    '!dist/assets/*.png',
    '!dist/assets/*.svg',
    '!dist/assets/*.webp',
  ])
})

test('正式 nginx 只在原本 CSP 的 connect-src 加入兩個 GAS 來源', async () => {
  const [config, baseline] = await Promise.all([read('web.conf'), read('web.conf', testSite)])
  expect(config).toBe(baseline.replace(
    "connect-src 'self';", "connect-src 'self' https://script.google.com https://script.googleusercontent.com;",
  ))
})

test('專用通道以佔位站名和編號分流，舊 API 與未知站名回 404', async () => {
  const tunnel = load(await read('cloudflared-config.example.yml'))
  expect(tunnel.tunnel).toBe('<TUNNEL_ID>')
  expect(tunnel['credentials-file']).toBe('/run/secrets/tunnel_credentials')
  expect(tunnel.ingress).toEqual([
    { hostname: 'ppt.example.com', path: '^/api/v2/', service: 'http://api:3011' },
    { hostname: 'ppt.example.com', path: '^/api(/|$)', service: 'http_status:404' },
    { hostname: 'ppt.example.com', service: 'http://web:8080' },
    { service: 'http_status:404' },
  ])
  const route = (hostname, path) => tunnel.ingress.find(rule =>
    (!rule.hostname || rule.hostname === hostname) && (!rule.path || new RegExp(rule.path).test(path)),
  )?.service
  expect(route('ppt.example.com', '/api/v2/auth/login')).toBe('http://api:3011')
  for (const path of ['/api', '/api/v2', '/api/v1/', '/api/v20/']) {
    expect(route('ppt.example.com', path)).toBe('http_status:404')
  }
  expect(route('ppt.example.com', '/apiculture')).toBe('http://web:8080')
  expect(route('unknown.example.com', '/api/v2/auth/login')).toBe('http_status:404')
})
