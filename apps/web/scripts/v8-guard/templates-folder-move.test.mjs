import test from 'node:test'
import assert from 'node:assert/strict'
import { templatePage, capture } from './templates-lane-helper.mjs'
for (const width of [1152, 1440]) test(`フォルダ移動の選択欄を横長の同じ行に置く ${width}`, async () => {
  const { browser, page } = await templatePage('/templates', width)
  try {
    const row = page.locator('tr[data-row-id]').first()
    await row.waitFor()
    await row.getByRole('button', { name: /の操作$/ }).click()
    await page.getByRole('menuitem', { name: /フォルダへ移す/ }).click()
    const dialog = page.getByRole('dialog').last()
    const input = dialog.getByRole('button', { name: '移動先のフォルダ' })
    await input.waitFor()
    const labelBox = await dialog.locator('label[for="template-move-folder"]').boundingBox()
    const inputBox = await input.boundingBox()
    await capture(page, 'a0c77216-folder-move', width)
    assert.ok(inputBox.width >= 200, `選択欄が狭い ${inputBox.width}`)
    assert.ok(Math.abs(labelBox.y + labelBox.height / 2 - inputBox.y - inputBox.height / 2) <= 2, JSON.stringify({ labelBox, inputBox }))
    await capture(page, 'a0c77216-folder-move', width)
  } finally { await page.close(); await browser.close() }
})
