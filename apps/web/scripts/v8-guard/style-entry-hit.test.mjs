import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { connectGuardBrowser } from './browser-session.mjs'
import { mockFetch } from './mock-local.mjs'
import { stubApi } from './speed-budget.mjs'
import { PARITY_INIT } from '../../../../scripts/visual-qa/v8-parity.mjs'
import { styleDashboardMock } from '../../../../scripts/visual-qa/style-dashboard-mock.mjs'

const base = process.env.V8_GUARD_BASE || 'http://127.0.0.1:4310'
const output = process.env.V8_GUARD_ARTIFACT_DIR || '/tmp/v8-guard/style-entry-hit'
mkdirSync(output, { recursive: true })
const POPUP_DISMISSED = 'lh:v8:first-run-popup-dismissed:visual-qa-account'

/* 押せる範囲は見張り（polish-rules-browser の hit-size）と同じ測り方：要素の箱に、透明な ::before の広がりを足す。 */
const measure = () => [...document.querySelectorAll('[data-style-change-entry] a[href], [data-style-change-entry] button')].map(el => {
  const r = el.getBoundingClientRect(), before = getComputedStyle(el, '::before')
  const box = before.content === 'none' || before.position !== 'absolute' ? r : {
    left: r.left + Math.min(0, parseFloat(before.left) || 0), right: r.right - Math.min(0, parseFloat(before.right) || 0),
    top: r.top + Math.min(0, parseFloat(before.top) || 0), bottom: r.bottom - Math.min(0, parseFloat(before.bottom) || 0),
  }
  return {
    where: el.closest('[role="dialog"]') ? 'popup' : 'card',
    text: el.textContent.trim(),
    width: box.right - box.left, height: box.bottom - box.top,
    lineHeight: getComputedStyle(el).lineHeight, fontSize: getComputedStyle(el).fontSize, ownHeight: r.height,
  }
})

for (const width of [1024, 1152, 1440]) for (const place of ['popup', 'card']) test(`標準のダッシュボードの${place === 'popup' ? 'はじめの設定のポップアップ' : 'はじめにやること'}で、スタイルの入口の押せる範囲が ${width} で 24 以上ある`, async () => {
  styleDashboardMock('PUT', '/api/dashboard/style', new URLSearchParams(), { style: 'standard' })
  const browser = await connectGuardBrowser()
  const context = await browser.newContext({ viewport: { width, height: 1080 }, locale: 'ja-JP', reducedMotion: 'reduce' })
  try {
    const page = await context.newPage()
    const init = { ...PARITY_INIT }
    if (place === 'popup') delete init[POPUP_DISMISSED]
    await page.addInitScript(values => { for (const [key, value] of Object.entries(values)) localStorage.setItem(key, value) }, init)
    await stubApi(page, async (method, path) => {
      const response = await mockFetch(method, path)
      if (method === 'GET' && new URL(path, base).pathname === '/api/dashboard/style') {
        const body = JSON.parse(response.body)
        body.data.style = 'standard'
        body.data.styleSelected = true
        return { ...response, body: JSON.stringify(body) }
      }
      return response
    })
    await page.goto(`${base}/`, { waitUntil: 'networkidle' })
    const scope = place === 'popup' ? page.getByRole('dialog') : page.locator('main')
    const entry = scope.locator('[data-style-change-entry] a[href]').first()
    await entry.waitFor({ state: 'visible' })
    await entry.scrollIntoViewIfNeeded()
    const found = (await page.evaluate(measure)).filter(item => item.where === place)
    await page.screenshot({ path: join(output, `${place}-${width}.png`), animations: 'disabled' })
    assert.ok(found.length > 0, `${place} ${width}: 入口が見つからない`)
    for (const item of found) {
      assert.equal(item.text, 'スタイルを変更する')
      assert.ok(item.width >= 23.5 && item.height >= 23.5, `${place} ${width}: ${Math.round(item.width)}×${Math.round(item.height)}`)
      assert.ok(item.ownHeight < 23.5, `${place} ${width}: 見た目の行の高さを広げずに当たりだけを広げる（${item.ownHeight}）`)
    }
  } finally {
    await context.close()
    await browser.close()
  }
})
