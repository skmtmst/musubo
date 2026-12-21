import test from 'node:test'
import assert from 'node:assert/strict'
import { templatePage, capture } from './templates-lane-helper.mjs'
for (const width of [1152, 1440]) test(`右欄は名前を繰り返さず見出しで変更できる ${width}`, async () => {
  const { browser, page } = await templatePage('/templates', width)
  try {
    const row = page.locator('tr[data-row-id]').first()
    await row.waitFor()
    await row.locator('[data-list-name-description]').click()
    const panel = page.getByRole('dialog')
    await panel.waitFor()
    assert.equal(await panel.locator('[data-detail-label]').filter({ hasText: /^名前$/ }).count(), 0)
    assert.equal(await panel.locator('header').getByRole('button', { name: 'テンプレートの名前を変更する' }).count(), 1)
    await capture(page, '1b99e804-drawer-name', width)
  } finally { await page.close(); await browser.close() }
})
