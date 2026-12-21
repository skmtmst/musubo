import test from 'node:test'
import assert from 'node:assert/strict'
import { templatePage, capture } from './templates-lane-helper.mjs'

for (const width of [1152, 1440]) test(`リッチメッセージの6面と画像の高さをそろえる ${width}`, async () => {
  const { browser, page } = await templatePage('/templates/edit?kind=rich_message', width)
  try {
    const choose = page.getByRole('radio', { name: /6面/ }).first()
    await choose.waitFor()
    await choose.click()
    const canvas = page.locator('[data-tap-area-canvas="image"]')
    const list = page.getByRole('list', { name: '面の一覧' })
    await canvas.scrollIntoViewIfNeeded()
    const imageBox = await canvas.boundingBox(), listBox = await list.boundingBox()
    assert.ok(Math.abs(imageBox.height - listBox.height) <= 1, `画像${imageBox.height} 面${listBox.height}`)
    assert.equal(await list.getByRole('button').count(), 6)
    await capture(page, '5f4ae086-six-areas', width)
  } finally { await page.close(); await browser.close() }
})
