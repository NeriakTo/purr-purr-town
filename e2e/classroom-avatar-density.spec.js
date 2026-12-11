import { expect, test } from '@playwright/test'
import { openClassroomPassport, openStudentCheckin } from './classroom-fixture.js'

test.use({ deviceScaleFactor: 1, viewport: { width: 1180, height: 820 } })

async function expectLargeAvatar(image) {
  await expect.poll(() => image.evaluate(node => ({
    url: node.currentSrc, width: node.naturalWidth,
  }))).toMatchObject({ url: /-80-[^/]+\.webp$/, width: 80 })
}

test('像素比 1 的學生點收卡使用 80 像素頭像', async ({ page }) => {
  await openStudentCheckin(page)
  await expectLargeAvatar(page.locator('.ppt-student-mode__card[data-seat="1"] .ppt-avatar img'))
})

test('像素比 1 的護照左欄使用 80 像素頭像', async ({ page }) => {
  await openClassroomPassport(page)
  await expectLargeAvatar(page.locator('.ppt-passport-identity .ppt-avatar img'))
})
