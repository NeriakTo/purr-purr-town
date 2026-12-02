export async function revealWorkFunctions(page) {
  if (page.viewportSize()?.width !== 390) return
  const menu = page.locator('.ppt-work-topbar').getByRole('button', { name: '功能選單' })
  if (await menu.getAttribute('aria-expanded') === 'false') await menu.click()
}
