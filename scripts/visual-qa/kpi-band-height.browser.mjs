/** 実画面で数の帯の余白、遅い応答中の高さ、読み込みのアクセシビリティを守る。 */
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from '@playwright/test'
import { stubApi } from '../../apps/web/scripts/v8-guard/speed-budget.mjs'
import { mockFetch } from '../../apps/web/scripts/v8-guard/mock-local.mjs'

const [base = 'http://127.0.0.1:18989', evidence] = process.argv.slice(2)
assert.ok(['localhost', '127.0.0.1'].includes(new URL(base).hostname))
if (evidence) mkdirSync(evidence, { recursive: true })
const cases = [
  { key: 'merged', path: '/friends?tab=merged', hold: path => path.startsWith('/api/users-grouped') },
  { key: 'searches', path: '/tags?tab=searches', hold: path => path.startsWith('/api/saved-searches') },
  { key: 'ads', path: '/inflow-links?tab=connections', hold: path => path.startsWith('/api/ad-platforms') },
  { key: 'operator', path: '/line-notifications?tab=operator', hold: path => path.startsWith('/api/line-notifications/operator-rules') },
]
const results = []

async function fixture(method, path) {
  const reply = await mockFetch(method, path)
  if (path.startsWith('/api/users-grouped')) {
    const payload = JSON.parse(reply.body)
    payload.data.memberAccountId = new URL(path, base).searchParams.get('memberAccountId')
    reply.body = JSON.stringify(payload)
  }
  return reply
}

async function prepare(page, fetchFixture = fixture) {
  await page.addInitScript(() => {
    sessionStorage.setItem('lh_auth_selection_cleared', '1')
    sessionStorage.setItem('lh_visual_qa_capture', '1')
    localStorage.setItem('lh_selected_account', 'visual-qa-account')
  })
  await stubApi(page, fetchFixture)
}

function geometry(band) {
  return band.evaluate(b => ({
    height: b.getBoundingClientRect().height,
    hasDetail: Boolean(b.querySelector('[data-kpi-detail-present]')),
    cells: [...b.querySelectorAll(':scope > [data-design-version]')].map(c => {
      const r = c.getBoundingClientRect()
      const head = c.firstElementChild.getBoundingClientRect()
      const value = c.querySelector('[data-kpi-value], [data-kpi-skeleton]').getBoundingClientRect()
      return { top: head.top - r.top, bottom: r.bottom - value.bottom }
    }),
  }))
}

function checkGaps(snapshot, label) {
  assert.ok(snapshot.cells.length > 0, label)
  if (!snapshot.hasDetail) for (const gap of snapshot.cells) {
    assert.ok(Math.abs(gap.top - gap.bottom) <= 2, `${label}: ${JSON.stringify(gap)}`)
  }
}

async function verifyLoading(browser, width, scenario) {
  const page = await browser.newPage({ viewport: { width, height: 1000 }, reducedMotion: 'reduce' })
  let release
  const gate = new Promise(resolve => { release = resolve })
  let heldRequests = 0
  try {
    await prepare(page, async (method, path) => {
      if (method === 'GET' && scenario.hold(path)) { heldRequests += 1; await gate }
      return fixture(method, path)
    })
    const response = await page.goto(`${base}${scenario.path}`, { timeout: 120000 })
    assert.equal(response.status(), 200)
    const band = page.locator('[data-kpi-strip]:visible').first()
    const busy = band.locator('[aria-busy="true"]').first()
    await busy.waitFor({ timeout: 60000 })
    assert.ok(heldRequests > 0, `${scenario.key}: 遅い応答を実際に待っている`)
    assert.ok(await busy.locator('[data-kpi-skeleton][aria-hidden="true"]').isVisible())
    const loadingDetails = await band.locator('[data-kpi-detail]').allTextContents()
    assert.ok(loadingDetails.every(text => !/読み込んでいます|読み込み中|集計中/.test(text)), `${width} ${scenario.key}: 読込専用の補足を重ねない`)
    const cdp = await page.context().newCDPSession(page)
    await busy.evaluate(el => el.setAttribute('data-kpi-loading-probe', ''))
    const { root } = await cdp.send('DOM.getDocument')
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '[data-kpi-loading-probe]' })
    const ax = await cdp.send('Accessibility.getPartialAXTree', { nodeId, fetchRelatives: false })
    const accessibleBusy = ax.nodes.filter(node => !node.ignored && node.properties?.some(p => p.name === 'busy' && p.value.type === 'boolean' && Boolean(p.value.value))).length
    await busy.evaluate(el => el.removeAttribute('data-kpi-loading-probe'))
    assert.ok(accessibleBusy > 0, `${scenario.key}: アクセシビリティツリーに busy が出る`)
    await cdp.detach()
    const before = await geometry(band)
    checkGaps(before, `${width} ${scenario.key} 読込中`)
    await page.evaluate(() => {
      window.__kpiHeightWatch = { active: true, frames: [] }
      const sample = () => {
        const watch = window.__kpiHeightWatch
        if (!watch.active) return
        const b = [...document.querySelectorAll('[data-kpi-strip]')].find(el => el.getBoundingClientRect().height > 0)
        if (b) watch.frames.push({ height: b.getBoundingClientRect().height, busy: Boolean(b.querySelector('[aria-busy="true"]')) })
        requestAnimationFrame(sample)
      }
      sample()
    })
    await page.waitForTimeout(1200)
    if (evidence) await page.screenshot({ path: join(evidence, `${width}-${scenario.key}-loading.png`) })
    release()
    await busy.waitFor({ state: 'hidden', timeout: 60000 })
    await page.waitForFunction(() => {
      const b = [...document.querySelectorAll('[data-kpi-strip]')].find(el => el.getBoundingClientRect().height > 0)
      return b && !b.querySelector('[aria-busy="true"]')
    }, {}, { timeout: 60000 })
    await page.waitForTimeout(800)
    const after = await geometry(band)
    checkGaps(after, `${width} ${scenario.key} 表示後`)
    const frames = await page.evaluate(() => { window.__kpiHeightWatch.active = false; return window.__kpiHeightWatch.frames })
    const heights = frames.map(frame => frame.height)
    const range = Math.max(...heights, before.height, after.height) - Math.min(...heights, before.height, after.height)
    assert.ok(range <= 1, `${width} ${scenario.key}: 読込中から表示後の高さの変化 ${range}px (${before.height}→${after.height})`)
    assert.ok(!((await band.textContent()) ?? '').includes('読み込めませんでした'), `${scenario.key}: 読込失敗を成功と数えない`)
    if (evidence) await page.screenshot({ path: join(evidence, `${width}-${scenario.key}-ready.png`) })
    results.push({ width, path: scenario.path, key: scenario.key, before, after, range, accessibleBusy, heldRequests, frames })
    console.log(`${width} ${scenario.key}: ${before.height}→${after.height}px / busy ${accessibleBusy}`)
  } finally { release(); await page.close() }
}

let browser
try {
  browser = await chromium.launch()
  for (const width of [1440, 1152]) {
    const page = await browser.newPage({ viewport: { width, height: 1000 } })
    try {
      await prepare(page)
      const response = await page.goto(`${base}/hq`, { timeout: 120000 })
      assert.equal(response.status(), 200)
      const band = page.locator('[data-list-skeleton] [data-kpi-strip]:not(:has([data-kpi-detail-present]))').first()
      await band.waitFor({ timeout: 60000 })
      checkGaps(await geometry(band), `${width} 統括`)
    } finally { await page.close() }
    for (const scenario of cases) await verifyLoading(browser, width, scenario)
  }
} catch (error) {
  console.error(error)
  process.exitCode = 1
} finally {
  if (evidence) writeFileSync(join(evidence, 'results.json'), JSON.stringify(results, null, 2))
  await browser?.close()
}
