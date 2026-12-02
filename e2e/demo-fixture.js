export async function skipDefaultDemoTasks(page) {
  await page.addInitScript(() => { globalThis.__pptTestSkipDefaultDemoTasks = true })
}
