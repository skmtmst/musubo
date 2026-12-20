import test from 'node:test'
import assert from 'node:assert/strict'
import { connectGuardBrowser } from './browser-session.mjs'
import { openPage } from './browser-env.mjs'
import { mockFetch } from './mock-local.mjs'
import scan from './close-plain-browser.mjs'

test('閉じるボタンの通常時の枠・地・影を検出する', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage()
    await page.setContent('<button data-close-control aria-label="閉じる" style="border:0;background:transparent;box-shadow:none;outline:0">×</button>')
    assert.deepEqual(await page.evaluate(scan), [])
    for (const style of ['border: 1px solid #ccc', 'outline: 1px solid #ccc', 'box-shadow: 0 1px 2px #aaa', 'background: white']) {
      await page.locator('button').evaluate((el, css) => { el.style.cssText = 'border:0;background:transparent;box-shadow:none;outline:0;' + css }, style)
      assert.equal((await page.evaluate(scan)).length, 1, style)
    }
  } finally { await browser.close() }
})

test('共通の窓と右欄の閉じる操作は枠なしで、枠を付けると検出する', { skip: !process.env.V8_GUARD_URL }, async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await openPage(browser, { baseUrl: process.env.V8_GUARD_URL, route: '/restaurant-test/dashboard', width: 1440, stable: true, apiFetch: mockFetch })
    const later = page.getByRole('button', { name: 'あとで' })
    if (await later.isVisible().catch(() => false)) await later.click()
    const open = page.getByRole('button', { name: '予約を入れる', exact: true })
    assert.equal(await open.count(), 1, await page.locator('main').innerText())
    await open.click()
    const dialog = page.getByRole('dialog', { name: '予約を入れる', exact: true })
    const button = dialog.locator('[data-close-control]')
    await button.waitFor()
    await page.mouse.move(0, 0)
    assert.deepEqual(await page.evaluate(scan), [])
    await button.evaluate(el => { el.style.border = '1px solid black' })
    assert.equal((await page.evaluate(scan)).length, 1)
    await button.evaluate(el => { el.style.border = '' })
    await button.click()
    await page.getByRole('dialog', { name: '予約を入れる' }).waitFor({ state: 'hidden' })
    await page.getByRole('button', { name: 'ウォークイン', exact: true }).click()
    await page.getByRole('dialog', { name: 'ウォークインを入れる' }).locator('[data-close-control]').waitFor()
    await page.mouse.move(0, 0)
    assert.deepEqual(await page.evaluate(scan), [])
  } finally { await browser.close() }
})
