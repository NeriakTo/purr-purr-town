import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'

const script = fileURLToPath(new URL('../../deploy/production/backup.sh', import.meta.url))
const dockerLookup = 'ps --filter label=com.docker.compose.project=purrtown-prod --filter label=com.docker.compose.service=db --format {{.ID}}'

function withBackupFixture(work) {
  const fixture = mkdtempSync(join(tmpdir(), 'ppt-backup-'))
  try {
    const command = join(fixture, 'fake-compose-exec')
    const root = mkdtempSync(join(fixture, 'backups with spaces-'))
    writeFileSync(command, `#!/bin/bash
set -eu
case "$*" in
  'pg_dump -U postgres -d ppt_prod -Fc --create')
    printf '%s' "$FIXTURE_CONTENTS"
    [[ "$FIXTURE_FAIL" != dump ]] || exit 21
    ;;
  'pg_restore -l')
    [[ "$(cat)" = "$FIXTURE_CONTENTS" ]] || exit 22
    [[ "$FIXTURE_FAIL" != list ]] || exit 23
    printf '%s\\n' ';     Format: CUSTOM' ';     Dumped from database version: 16.0'
    [[ "$FIXTURE_FAIL" != incomplete ]] || exit 0
    printf '%s\\n' '123; 0 456 TABLE DATA public teachers postgres' \\
      '124; 0 457 TABLE DATA ppt classes ppt_owner' \\
      '125; 0 458 TABLE DATA ppt_web_state sessions ppt_owner'
    ;;
  *) exit 24 ;;
esac
`, { mode: 0o700 })
    const run = (label = 'daily', retain = 2, contents = 'backup contents', fail = '', options = {}) => execFileSync(
      'bash', [script, root, label, String(retain)], {
        env: { ...process.env, PPT_BACKUP_EXEC: command, FIXTURE_CONTENTS: contents, FIXTURE_FAIL: fail, ...options },
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
    const directories = () => readdirSync(root).sort()
    const dump = directory => readFileSync(join(root, directory, 'ppt_prod.dump'), 'utf8')
    const dockerLog = join(fixture, 'docker.log')
    const runWithDocker = ({ containers = 'fixture-db', failure = '' } = {}) => {
      writeFileSync(join(fixture, 'docker'), `#!/bin/bash
set -eu
printf '%s\\n' "$*" >> "$FIXTURE_DOCKER_LOG"
case "$*" in
  '${dockerLookup}')
    [[ "$FIXTURE_FAIL" != ps ]] || exit 25
    printf '%s\\n' "$FIXTURE_CONTAINERS"
    ;;
  'exec -i fixture-db '*)
    shift 3
    exec "$FIXTURE_DB_EXEC" "$@"
    ;;
  *) exit 26 ;;
esac
`, { mode: 0o700 })
      return run('daily', 1, 'backup contents', failure, {
        PATH: `${fixture}:${process.env.PATH}`,
        PPT_BACKUP_EXEC: undefined,
        FIXTURE_DOCKER_LOG: dockerLog,
        FIXTURE_CONTAINERS: containers,
        FIXTURE_DB_EXEC: command,
      })
    }
    work({ root, run, directories, dump, runWithDocker, dockerLog })
  } finally {
    rmSync(fixture, { recursive: true, force: true })
  }
}

test('完成備份才發布私有 dump、清單、雜湊與 UTC 完成時間', () => {
  withBackupFixture(({ root, run, directories, dump }) => {
    run('before-import')
    const [directory] = directories()
    expect(directories()).toHaveLength(1)
    const path = join(root, directory)
    expect(statSync(path).mode & 0o777).toBe(0o700)
    expect(readdirSync(path).sort()).toEqual(['completed-at', 'ppt_prod.dump', 'ppt_prod.dump.list', 'ppt_prod.dump.sha256'])
    for (const name of readdirSync(path)) expect(statSync(join(path, name)).mode & 0o777).toBe(0o600)
    expect(dump(directory)).toBe('backup contents')
    const sha256 = createHash('sha256').update(dump(directory)).digest('hex')
    expect(readFileSync(join(path, 'ppt_prod.dump.sha256'), 'utf8')).toBe(sha256 + '  ppt_prod.dump\n')
    expect(readFileSync(join(path, 'completed-at'), 'utf8')).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ\n$/)
    expect(readFileSync(join(path, 'ppt_prod.dump.list'), 'utf8')).toContain('Dumped from database version: 16.0')
  })
})

test.each([
  ['dump', '傾印失敗'],
  ['list', '清單指令失敗'],
  ['incomplete', '清單缺少預期資料表'],
])('%s 時拒絕發布且保留暫存檔（%s）', (failure) => {
  withBackupFixture(({ root, run, directories }) => {
    expect(() => run('before-cutover', 2, 'failed contents', failure)).toThrow()
    const [directory] = directories()
    expect(readdirSync(join(root, directory))).not.toContain('ppt_prod.dump')
    expect(readFileSync(join(root, directory, 'ppt_prod.dump.partial'), 'utf8')).toBe('failed contents')
  })
})

test('每日輪替只保留最近兩份，手動備份不觸發輪替也不被刪除', () => {
  withBackupFixture(({ run, directories, dump }) => {
    run('daily', 2, 'oldest')
    run('daily', 2, 'second')
    run('before-upgrade', 1, 'manual')
    expect(directories().map(dump)).toEqual(expect.arrayContaining(['oldest', 'second', 'manual']))
    run('daily', 2, 'latest')
    expect(directories().map(dump).sort()).toEqual(['latest', 'manual', 'second'])
  })
})

test('本次備份失敗不輪替，之後成功也會保留診斷用暫存檔', () => {
  withBackupFixture(({ root, run, directories, dump }) => {
    run('daily', 2, 'first')
    run('daily', 2, 'second')
    const good = directories()
    expect(() => run('daily', 1, 'failed contents', 'list')).toThrow()
    expect(good.map(dump)).toEqual(['first', 'second'])
    const failed = directories().find(directory => !good.includes(directory))
    run('daily', 1, 'latest')
    expect(directories()).toContain(failed)
    expect(readFileSync(join(root, failed, 'ppt_prod.dump.partial'), 'utf8')).toBe('failed contents')
    expect(directories().filter(directory => directory !== failed).map(dump)).toEqual(['latest'])
  })
})

test('拒絕路徑型用途標籤及無效保留數', () => {
  withBackupFixture(({ run, directories }) => {
    expect(() => run('../fixture', 2)).toThrow(/用法/)
    expect(() => run('daily', 0)).toThrow(/用法/)
    expect(directories()).toEqual([])
  })
})

test('備份鎖已被占用時保留既有備份及他人的鎖', () => {
  withBackupFixture(({ root, run, directories, dump, runWithDocker, dockerLog }) => {
    run('daily', 2, 'first')
    run('daily', 2, 'second')
    const good = directories()
    const lock = join(root, '.backup.lock')
    // Keep the lock empty so an accidental rmdir can remove it and fail this test.
    mkdirSync(lock)
    const lockInode = statSync(lock).ino
    const before = directories()
    expect(() => runWithDocker()).toThrow(/無法取得備份鎖/)
    expect(existsSync(dockerLog)).toBe(false)
    expect(directories()).toEqual(before)
    expect(good.map(dump)).toEqual(['first', 'second'])
    expect(statSync(lock).ino).toBe(lockInode)
  })
})

test('預設備份依兩個標籤查找容器並直接執行傾印與清單命令', () => {
  withBackupFixture(({ runWithDocker, dockerLog, directories, dump }) => {
    runWithDocker()
    expect(readFileSync(dockerLog, 'utf8').trimEnd().split('\n')).toEqual([
      dockerLookup,
      'exec -i fixture-db pg_dump -U postgres -d ppt_prod -Fc --create',
      'exec -i fixture-db pg_restore -l',
    ])
    expect(directories().map(dump)).toEqual(['backup contents'])
  })
})

test.each([
  ['零個容器', '', '', /找不到.*資料庫容器/],
  ['兩個容器', 'fixture-db\nother-db', '', /找到 2 個.*資料庫容器/],
  ['查找失敗', '', 'ps', /無法查詢.*資料庫容器/],
])('預設備份遇到%s時不建立備份目錄也不輪替', (_label, containers, failure, message) => {
  withBackupFixture(({ run, runWithDocker, dockerLog, directories, dump }) => {
    run('daily', 2, 'first')
    run('daily', 2, 'second')
    const before = directories()
    expect(() => runWithDocker({ containers, failure })).toThrow(message)
    expect(readFileSync(dockerLog, 'utf8')).toBe(`${dockerLookup}\n`)
    expect(directories()).toEqual(before)
    expect(directories().map(dump)).toEqual(['first', 'second'])
  })
})

test.each([
  ['dump', /pg_dump.*失敗/],
  ['list', /pg_restore.*失敗/],
])('預設備份的 %s 指令失敗時回報命令且不發布或輪替', (failure, message) => {
  withBackupFixture(({ root, run, runWithDocker, directories, dump }) => {
    run('daily', 2, 'first')
    run('daily', 2, 'second')
    const good = directories()
    expect(() => runWithDocker({ failure })).toThrow(message)
    const failed = directories().filter(directory => !good.includes(directory))
    expect(failed).toHaveLength(1)
    expect(readdirSync(join(root, failed[0]))).not.toContain('ppt_prod.dump')
    expect(good.map(dump)).toEqual(['first', 'second'])
  })
})
