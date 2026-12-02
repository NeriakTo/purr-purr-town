import { expect, test } from '@playwright/test'
import { captureBlobs, checkDownload, enter, exportButton, name, readState, release, service, settings, shownTime } from './class-backup-fixture.js'
import { back, boot, button, changeLogin, origins, readLogin, signIn } from './teacher-entry-fixture.js'

test.use({ viewport: { width: 1180, height: 844 }, reducedMotion: 'reduce' })
for (const action of ['仍在設定', '切班', '登出']) {
  test('匯出直連標頭遺失，由備援回應時' + action, async ({ page, context }) => {
    const { api } = origins()
    const relay = api.origin + '/api/v2/test-backup-relay'
    const model = service()
    const entered = release()
    const pending = release()
    const finished = release()
    let direct = 0
    let relayed = 0
    model.export = async ({ route }) => {
      direct++
      await route.abort('failed')
    }
    const requests = await model.add(context)
    await context.route(relay, async route => {
      relayed++
      expect(new URL(route.request().url()).hostname).toBe('127.0.0.1')
      const envelope = JSON.parse(route.request().postData())
      expect(envelope.path).toBe('/api/v2/read/export')
      const backup = model.record(JSON.parse(envelope.body_text).class_id)
      entered.resolve()
      await pending.promise
      try {
        await route.fulfill({ json: { v: 1, http_status: 200, body_text: JSON.stringify(backup) } })
      } catch (error) {
        if (action === '仍在設定') throw error
      } finally {
        finished.resolve()
      }
    })
    await page.addInitScript(url => { window.__pptTestBackupRelay = url }, relay)
    await captureBlobs(page)
    await boot(page)
    await signIn(page)
    await enter(page, name)
    await settings(page)
    const control = exportButton(page)
    await expect(control).toBeVisible({ timeout: 1800 })
    const downloads = []
    page.on('download', item => downloads.push(item))
    const download = action === '仍在設定' ? page.waitForEvent('download', { timeout: 5000 }) : null
    const login = await readLogin(page)
    await control.click()
    await entered.promise
    if (action === '切班') {
      await page.keyboard.press('Escape')
      await back(page).click()
      await enter(page, '測試班02')
    } else if (action === '登出') {
      await changeLogin(page, null)
      await expect(button(page, '登入')).toBeVisible()
    }
    const prior = await readState(page)
    pending.resolve()
    await finished.promise
    if (download) {
      await checkDownload(page, await download, 'ppt_backup_測試01___________測試02_20261202.json', model.results[0])
      await expect(page.getByText(shownTime, { exact: true })).toBeVisible()
      expect(downloads).toHaveLength(1)
    } else {
      expect(downloads).toHaveLength(0)
      expect(await page.evaluate(() => window.backupBlobs.size)).toBe(0)
      expect(await readState(page)).toEqual(prior)
      expect(await readLogin(page)).toEqual(action === '登出' ? undefined : login)
    }
    expect(direct).toBe(1)
    expect(relayed).toBe(1)
    expect(requests.filter(({ path }) => path.endsWith('/ops'))).toEqual([])
  })
}
