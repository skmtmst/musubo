import test from 'node:test'
import assert from 'node:assert/strict'
import { templatePage, capture } from './templates-lane-helper.mjs'

for (const width of [1152, 1440]) test(`リッチメッセージの6面と画像の高さをそろえる ${width}`, async () => {
  const { browser, page } = await templatePage('/templates/edit?kind=rich_message', width)
  try {
    const choose = page.getByRole('radio', { name: /6面/ }).first()
    await choose.waitFor()
    await choose.click()
    // 画像を入れる欄（面の線と記号を重ねた、枠線を含む正方形）。下の「画像を選ぶ」などの操作は高さに含めない。
    const canvas = page.locator('[data-tap-area-canvas="media"]').filter({ has: page.locator('[data-part="tap-area"]') }).locator('div:has(> [data-part="tap-area"])').locator('..')
    const list = page.getByRole('list', { name: '面の一覧' })
    await canvas.scrollIntoViewIfNeeded()
    const imageBox = await canvas.boundingBox(), listBox = await list.boundingBox()
    assert.ok(Math.abs(imageBox.height - listBox.height) <= 1, `画像${imageBox.height} 面${listBox.height}`)
    assert.equal(await list.getByRole('button').count(), 6)
    assert.equal(await canvas.locator('[data-part="tap-area"]').count(), 6, '画像の上にも6面を重ねる')
    assert.ok(Math.abs(imageBox.width - imageBox.height) <= 1, `画像の欄は正方形 ${imageBox.width}×${imageBox.height}`)
    assert.ok(Math.abs(imageBox.y - listBox.y) <= 1, `画像と面の上端 ${imageBox.y}/${listBox.y}`)
    await capture(page, '5f4ae086-six-areas', width)
  } finally { await page.close(); await browser.close() }
})
