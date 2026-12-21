import test from 'node:test'
import assert from 'node:assert/strict'
import { templatePage, capture } from './templates-lane-helper.mjs'

for (const width of [1152, 1440]) test(`カルーセルのボタンは必須と表示する ${width}`, async () => {
  const { browser, page } = await templatePage('/templates/carousel', width)
  try {
    const input = page.getByRole('textbox', { name: 'カード1のボタン1の文字' })
    await input.waitFor()
    await input.scrollIntoViewIfNeeded()
    // 差し込み欄も、読み上げに必須を伝える。
    if (process.env.V8_REQUIRED_INPUT_FAULT === '1') await input.evaluate(element => element.removeAttribute('aria-required'))
    assert.equal(await input.getAttribute('aria-required'), 'true')
    for (const name of ['ボタンの文字', '押したときの動き']) {
      const label = page.locator('label').filter({ hasText: name }).first().locator('..')
      assert.match(await label.textContent(), /必須/)
      assert.doesNotMatch(await label.textContent(), /任意/)
    }
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await capture(page, 'N2-required', width)
  } finally { await page.close(); await browser.close() }
})
