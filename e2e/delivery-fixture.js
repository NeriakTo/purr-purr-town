export const deliveryDetails = page => page.locator('[data-banner="issue"] button', { hasText: '查看詳情' })

export async function seedDeliveryIssue(page) {
  await page.evaluate(() => window.__pptTest.demoClass.createNeedsAttention(1))
}

export async function seedWaitingConnection(page, count) {
  await page.evaluate(async count => {
    await window.__pptTest.demoClass.createPending(count)
    window.__pptTest.shell.setSyncInputs({ offline: true })
  }, count)
}
