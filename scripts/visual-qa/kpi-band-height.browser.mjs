/** 実画面の説明なしの帯で、上下の内側余白がそろうことを検査する。 */
import assert from 'node:assert/strict'
import { chromium } from '@playwright/test'
const [base = 'http://127.0.0.1:18989'] = process.argv.slice(2)
assert.ok(['localhost', '127.0.0.1'].includes(new URL(base).hostname))
const browser = await chromium.launch()
try {
  for (const width of [1440, 1152]) {
    const page = await browser.newPage({ viewport: { width, height: 1000 } })
    await page.addInitScript(() => {
      sessionStorage.setItem('lh_auth_selection_cleared', '1')
      sessionStorage.setItem('lh_visual_qa_capture', '1')
      localStorage.setItem('lh_selected_account', 'visual-qa-account')
    })
    const response = await page.goto(`${base}/hq`, { timeout: 120000 })
    assert.equal(response.status(), 200)
    const band = page.locator('[data-list-skeleton] [data-kpi-strip]:not(:has([data-kpi-detail-present]))').first()
    await band.waitFor({ timeout: 60000 })
    const gaps = await band.evaluate(b => [...b.querySelectorAll(':scope > [data-design-version]')].map(c => {
      const r = c.getBoundingClientRect()
      const head = c.firstElementChild.getBoundingClientRect()
      const value = c.querySelector('[data-kpi-value]').getBoundingClientRect()
      return { top: head.top - r.top, bottom: r.bottom - value.bottom }
    }))
    assert.ok(gaps.length > 0)
    for (const gap of gaps) assert.ok(Math.abs(gap.top - gap.bottom) <= 2, `${width}: ${JSON.stringify(gap)}`)
    await page.close()
  }
} finally { await browser.close() }
