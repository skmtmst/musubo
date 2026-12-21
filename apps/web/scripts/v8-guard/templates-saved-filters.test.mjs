import test from 'node:test'
import assert from 'node:assert/strict'
import { templatePage, capture } from './templates-lane-helper.mjs'

for (const width of [1152, 1440]) test(`テンプレートの絞り込みはよく使う絞り込みへまとめる ${width}`, async () => {
  const { browser, page } = await templatePage('/templates', width)
  try {
    await page.locator('tr[data-row-id]').first().waitFor()
    const menu = page.getByRole('button', { name: 'よく使う絞り込み', exact: true })
    assert.equal(await page.getByRole('button', { name: '差し込みあり', exact: true }).count(), 0)
    assert.equal(await page.getByRole('button', { name: '使っていない', exact: true }).count(), 0)
    await menu.click()
    await page.getByRole('menuitem', { name: '差し込みあり', exact: true }).waitFor()
    assert.equal(await page.getByRole('menuitem', { name: '使っていない', exact: true }).count(), 1)
    await capture(page, '9b0d2325-saved-filters', width)
  } finally { await page.close(); await browser.close() }
})

import { mockFetch } from './mock-local.mjs'
async function hqFixture(method, path) {
  const result = await mockFetch(method, path)
  if (!path.startsWith('/api/staff/me')) return result
  const json = JSON.parse(result.body); json.data.accountScope = 'all'
  return { ...result, body: JSON.stringify(json) }
}
for (const width of [1152, 1440]) test(`統括も差し込みと未配布を絞り込みメニューへまとめる ${width}`, async () => {
  const { browser, page } = await templatePage('/hq/templates', width, hqFixture)
  try {
    await page.locator('tr[data-row-id]').first().waitFor()
    assert.equal(await page.getByRole('button', { name: '差し込みあり', exact: true }).count(), 0)
    assert.equal(await page.getByRole('button', { name: '未配布', exact: true }).count(), 0)
    await page.getByRole('button', { name: 'よく使う絞り込み', exact: true }).click()
    await page.getByRole('menuitem', { name: '差し込みあり', exact: true }).waitFor()
    assert.equal(await page.getByRole('menuitem', { name: '未配布', exact: true }).count(), 1)
    await capture(page, '9b0d2325-hq-saved-filters', width)
  } finally { await page.close(); await browser.close() }
})
