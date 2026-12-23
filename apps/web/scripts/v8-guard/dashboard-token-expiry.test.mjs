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
const output = process.env.V8_GUARD_ARTIFACT_DIR || '/tmp/v8-guard/dashboard-token-expiry'
mkdirSync(output, { recursive: true })

const expiries = [
  { status: 'valid', label: 'トークンの期限に余裕があります', daysLeft: 200 },
  { status: 'expiring', label: 'LINE のトークンを自動で取り替えられていません。アカウントの資格情報を確かめてください', daysLeft: 5 },
  { status: 'expired', label: 'トークンの期限が切れています', daysLeft: -3 },
  { status: 'unknown', label: 'トークンの期限は未確認', daysLeft: null },
]

for (const width of [1440, 1152]) for (const expiry of expiries) test(`標準のダッシュボードの接続状態で、トークンの期限（${expiry.status}）が ${width} で切れずに1行に収まる`, async () => {
  styleDashboardMock('PUT', '/api/dashboard/style', new URLSearchParams(), { style: 'standard' })
  const browser = await connectGuardBrowser()
  const context = await browser.newContext({ viewport: { width, height: 1080 }, locale: 'ja-JP', reducedMotion: 'reduce' })
  try {
    const page = await context.newPage()
    await page.addInitScript(values => { for (const [key, value] of Object.entries(values)) localStorage.setItem(key, value) }, PARITY_INIT)
    await stubApi(page, async (method, path) => {
      const response = await mockFetch(method, path)
      const url = new URL(path, base)
      if (method === 'GET' && url.pathname === '/api/dashboard/style') {
        const body = JSON.parse(response.body)
        body.data.style = 'standard'
        body.data.styleSelected = true
        body.data.styleMode = 'configured'
        return { ...response, body: JSON.stringify(body) }
      }
      if (method === 'GET' && url.pathname === '/api/line-accounts') {
        const body = JSON.parse(response.body)
        body.data = body.data.map(account => ({ ...account, tokenExpiry: expiry }))
        return { ...response, body: JSON.stringify(body) }
      }
      return response
    })
    await page.goto(`${base}/`, { waitUntil: 'networkidle' })
    const key = page.getByText('トークンの期限', { exact: true })
    await key.waitFor({ state: 'visible' })
    await key.scrollIntoViewIfNeeded()
    const row = await key.evaluate(node => {
      const value = node.nextElementSibling
      const keyBox = node.getBoundingClientRect(), valueBox = value.getBoundingClientRect(), rowBox = node.parentElement.getBoundingClientRect()
      const lineHeight = parseFloat(getComputedStyle(value).lineHeight) || valueBox.height
      return {
        text: value.textContent,
        title: value.getAttribute('title'),
        clipped: value.scrollWidth > value.clientWidth + 1,
        keyClipped: node.scrollWidth > node.clientWidth + 1,
        oneLine: valueBox.height <= lineHeight * 1.5,
        inside: valueBox.right <= rowBox.right + 0.5 && keyBox.left >= rowBox.left - 0.5,
        overlap: keyBox.right > valueBox.left + 0.5,
      }
    })
    await page.screenshot({ path: join(output, `${expiry.status}-${width}.png`), animations: 'disabled' })
    assert.deepEqual(
      { clipped: row.clipped, keyClipped: row.keyClipped, oneLine: row.oneLine, inside: row.inside, overlap: row.overlap },
      { clipped: false, keyClipped: false, oneLine: true, inside: true, overlap: false },
      `${width} ${expiry.status}: ${row.text}`,
    )
    assert.equal(row.title, expiry.label)
  } finally {
    await context.close()
    await browser.close()
  }
})
