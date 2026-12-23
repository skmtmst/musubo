import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { connectGuardBrowser } from './browser-session.mjs'
import { openPage } from './browser-env.mjs'
import { mockFetch } from './mock-local.mjs'

for (const width of [1152, 1440]) {
  test(`かんたん送信の本人確認を重ねて再開・キャンセルできる ${width}`, async () => {
    const browser = await connectGuardBrowser()
    let page
    let creates = 0, sends = 0
    const json = (data, status = 200) => ({ status, body: JSON.stringify(data) })
    try {
      page = await openPage(browser, {
        baseUrl: process.env.V8_GUARD_BASE || 'http://127.0.0.1:4068', route: '/broadcasts', width, stable: true,
        apiFetch: async (method, path) => {
          if (path === '/api/broadcasts' && method === 'POST') { creates++; return json({ success: true, data: { id: 'stepup-draft' } }) }
          if (path === '/api/broadcasts/stepup-draft/send') { sends++; return sends <= 2 ? json({ code: 'STEP_UP_REQUIRED', error: '本人確認が必要です' }, 401) : json({ success: true, data: { status: 'sending' } }) }
          if (path === '/api/auth/step-up') return json({ success: true, data: { token: 'guard-grant' } })
          if (path.includes('/approval-config')) return json({ success: true, data: { threshold: 1000, singleOperator: false } })
          if (path === '/api/broadcasts/preflight') return json({ success: true, data: { audienceCount: 10, hiddenExcluded: 0 } })
          if (path === '/api/broadcasts/stepup-draft') return json({ success: true, data: { id: 'stepup-draft', status: 'draft' } })
          return mockFetch(method, path)
        },
      })
      await page.getByRole('button', { name: '配信を作る', exact: true }).click()
      await page.getByText('かんたんに送る', { exact: true }).click()
      const quick = page.getByRole('dialog', { name: 'かんたんに送る' })
      await quick.getByRole('radio', { name: '友だち全員' }).click()
      await quick.getByRole('radio', { name: '今すぐ', exact: true }).click()
      await quick.getByLabel('本文', { exact: true }).fill('本人確認の動作点検')
      await quick.getByRole('button', { name: '確認へ進む', exact: true }).click()
      const send = page.locator('[role="dialog"], [role="alertdialog"]').filter({ visible: true }).getByRole('button', { name: '送る', exact: true })
      assert.equal(creates + sends, 0, '確認へ進むだけでは送らない')
      await send.click()
      const prompt = page.getByRole('dialog', { name: '認証アプリで本人確認' })
      await prompt.waitFor()
      assert.equal(creates, 1)
      assert.equal(sends, 1)
      assert.equal(await page.getByText(/ログインの状態が切れ/).count(), 0)
      const rect = await prompt.boundingBox()
      assert.ok(rect && rect.x >= 0 && rect.x + rect.width <= width, '本人確認の窓が左右にはみ出さない')
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
      const out = process.env.STEPUP_SHOTS || '/tmp/stepup-shots'
      await mkdir(out, { recursive: true })
      await page.screenshot({ path: `${out}/step-up-${width}.png` })
      await prompt.getByRole('button', { name: '閉じる', exact: true }).click()
      await prompt.waitFor({ state: 'hidden' })
      assert.equal(sends, 1, 'キャンセルでは送信しない')
      await send.click()
      await prompt.waitFor()
      await prompt.getByLabel('1桁目', { exact: true }).fill('123456')
      await quick.waitFor({ state: 'hidden' })
      assert.equal(creates, 1)
      assert.equal(sends, 3)
    } finally { await page?.close(); await browser.close() }
  })
}
