import test from 'node:test'
import assert from 'node:assert/strict'
import { templatePage, capture } from './templates-lane-helper.mjs'
import { mockFetch } from './mock-local.mjs'
async function hqFixture(method, path) {
  const result = await mockFetch(method, path)
  const json = JSON.parse(result.body)
  if (path.startsWith('/api/staff/me')) json.data.accountScope = 'all'
  if (/^\/api\/hq\/templates\/[^/?]+$/.test(path) && json.data?.definition?.template) {
    json.data.definition.template.messageType = 'text'
    json.data.definition.template.messageContent = '予約の前日にお知らせします。'
    delete json.data.definition.asset
    delete json.data.definition.card
  }
  return { ...result, body: JSON.stringify(json) }
}
for (const width of [1152, 1440]) test(`統括の行は右欄、名前は編集 ${width}`, async () => {
  const { browser, page } = await templatePage('/hq/templates', width, hqFixture)
  try {
    const row = page.locator('tr[data-row-id]').first()
    await row.waitFor()
    assert.match(await row.locator('a[data-row-link]').getAttribute('href'), /mode=edit/)
    await row.locator('[data-list-name-description]').click()
    const panel = page.getByRole('dialog')
    await panel.waitFor()
    await panel.locator('[data-line-preview-part="device-frame"]').waitFor()
    assert.equal(await panel.locator('[data-detail-label]').filter({ hasText: /^名前$/ }).count(), 0)
    await panel.getByText('予約の前日にお知らせします。', { exact: true }).waitFor()
    assert.ok(await row.isVisible())
    await capture(page, '87ae23e9-hq-row', width)
  } finally { await page.close(); await browser.close() }
})
