export async function revealWorkFunctions(page) {
  const menu = page.locator('.ppt-work-topbar').getByRole('button', { name: '更多功能' })
  if (await menu.getAttribute('aria-expanded') === 'false') await menu.click()
}
