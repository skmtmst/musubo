/** 固定APIの管理画面で、道具の行・古い確認時刻・経路名の実測を守る。 */
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { chromium } from '@playwright/test'
const [base, out] = process.argv.slice(2)
assert.ok(base && ['127.0.0.1', 'localhost'].includes(new URL(base).hostname))
assert.ok(out)
mkdirSync(out, { recursive: true })
const browser = await chromium.launch()
const results = []
try {
 for (const width of [1440, 1152, 1024]) {
  const context = await browser.newContext({ viewport: { width, height: 1000 } })
  await context.addInitScript(() => {
   sessionStorage.setItem('lh_visual_qa_capture', '1')
   sessionStorage.setItem('lh_auth_selection_cleared', '1')
   localStorage.setItem('lh_selected_account', 'visual-qa-account')
  })
  const page = await context.newPage()
  let style = 'restaurant'
  await page.route('**/api/dashboard/style?**', async route => {
   const response = await route.fetch()
   const json = await response.json()
   if (json.data) json.data.style = style
   await route.fulfill({ json })
  })
  await page.route('**/api/operations/health**', async route => {
   const response = await route.fetch()
   const json = await response.json()
   const old = new Date(Date.now() - 89 * 86400000).toISOString()
   json.data.lastCheckedAt = old
   for (const result of json.data.latestRun?.results ?? []) result.observedAt = old
   await route.fulfill({ json })
  })
  for (const path of ['/events', '/automations', '/emergency', '/settings/connections', '/?tab=bookings', '/?tab=people', '/restaurant-test/reservations?view=list', '/settings/sns?source=hours']) {
   style = path.startsWith('/settings/sns') ? 'standard' : 'restaurant'
   await page.goto(base + path, { waitUntil: 'networkidle', timeout: 90000 })
   await page.waitForTimeout(500)
   const later = page.getByRole('button', { name: 'あとで', exact: true })
   if (await later.count() && await later.isVisible()) await later.click()
   const measurement = await page.evaluate(() => {
    const visible = e => e.getBoundingClientRect().width > 0
    const tools = [...document.querySelectorAll('[data-list-toolbar] button,[data-list-toolbar] input,[data-list-toolbar] select')].filter(visible).map(e => e.getBoundingClientRect().top)
    const cells = [...document.querySelectorAll('[role="cell"]')].filter(e => /^\d\d:\d\d/.test(e.textContent)).map(e => ({ width: e.clientWidth, content: e.scrollWidth, text: e.textContent }))
    const names = [...document.querySelectorAll('span')].filter(e => e.textContent === 'Instagram' && visible(e)).map(e => parseFloat(getComputedStyle(e).fontSize))
    const line = [...document.querySelectorAll('p')].find(e => /^未配席 [0-9,]+ 件/.test(e.textContent.trim()))
    const lineGap = line?.nextElementSibling ? line.nextElementSibling.getBoundingClientRect().top - line.getBoundingClientRect().bottom : null
    return { tools, cells, names, lineGap, overflow: document.documentElement.scrollWidth > innerWidth }
   })
   results.push({ width, path, ...measurement })
   await page.screenshot({ path: `${out}/${width}-${path.replaceAll('/', '_')}.png` })
   assert.equal(measurement.overflow, false, `${width} ${path}`)
   if (['/events', '/automations'].includes(path)) {
    assert.ok(measurement.tools.length >= 4)
    assert.ok(Math.max(...measurement.tools) - Math.min(...measurement.tools) <= 4, JSON.stringify(results.at(-1)))
    for (const filtered of [false, true]) {
     if (filtered) {
      await page.getByRole('button', { name: /^よく使う絞り込み/ }).click()
      await page.getByRole('menuitem', { name: path === '/events' ? '満席のイベントだけ' : /^動いている/ }).click()
     }
     for (const label of path === '/events' ? ['開催日順', '名前順'] : ['更新順', '回数順', '名前順']) {
      await page.getByLabel('並び順', { exact: true }).click()
      await page.getByRole('button', { name: label, exact: true }).click()
      await page.waitForTimeout(200)
      const tops = await page.locator('[data-list-toolbar] button,[data-list-toolbar] input,[data-list-toolbar] select').evaluateAll(nodes => nodes.filter(e => e.getBoundingClientRect().width > 0).map(e => e.getBoundingClientRect().top))
      results.push({ width, path, filtered, sort: label, tops })
      assert.ok(Math.max(...tops) - Math.min(...tops) <= 4, JSON.stringify(results.at(-1)))
     }
    }
   }
   if (path === '/emergency') {
    assert.ok(measurement.cells.some(c => c.text.includes('日前')))
    assert.ok(measurement.cells.every(c => c.content <= c.width + 1))
   }
   if (path === '/?tab=bookings') {
    assert.ok(measurement.lineGap >= 8 && measurement.lineGap <= 12, JSON.stringify(results.at(-1)))
   }
   if (path.includes('view=list')) {
    assert.ok(measurement.lineGap >= 8, JSON.stringify(results.at(-1)))
   }
   if (path.startsWith('/settings/sns')) {
    assert.equal(await page.getByRole('link', {name: '営業時間を開く'}).getAttribute('href'), '/booking/menus?tab=hours')
   }
   if (path === '/settings/connections') {
    assert.ok(measurement.names.length > 0)
    assert.ok(measurement.names.every(size => size === 13))
   }
  }
  await context.close()
 }
} finally {
 writeFileSync(`${out}/measurements.json`, JSON.stringify(results, null, 2))
 await browser.close()
}
