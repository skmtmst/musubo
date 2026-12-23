import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { connectGuardBrowser } from './browser-session.mjs'
import { openPage } from './browser-env.mjs'
import { mockFetch } from './mock-local.mjs'
import { styleDashboardMock } from '../../../../scripts/visual-qa/style-dashboard-mock.mjs'
import scanEdgeInset from './edge-inset-browser.mjs'
import scanLayoutDefects from './layout-defects-browser.mjs'
import { scanLayoutOverflow } from './layout-overflow.mjs'
import scanKpiBandGaps, { scanFolderToolbarAlign, scanPartGaps, scanNameSubAlign } from './kpi-band-gap-browser.mjs'
import { partGapProblems } from './part-gap-rules.mjs'

const routes = ['/tags', '/scenarios', '/broadcasts', '/reminders', '/auto-replies', '/form-submissions', '/contents', '/contents/vars', '/templates', '/rich-menus', '/webhooks', '/restaurant-test/reservations/waitlist']
const baseUrl = process.env.V8_GUARD_BASE || 'http://127.0.0.1:4310'
const output = process.env.LIST_INSET_EVIDENCE

function toolbarGeometry() {
  const visible = el => el.getBoundingClientRect().height > 0 && getComputedStyle(el).visibility !== 'hidden'
  const toolbar = [...document.querySelectorAll('[data-template-region="toolbar"]')].find(visible)
  if (!toolbar) throw new Error('一覧の道具の段がありません')
  const frame = toolbar.closest('[data-page-template]')
  const body = toolbar.closest('[data-list-folders]')
  const table = body.querySelector('table')
  if (!table) {
    const cards = body.querySelector('[data-card-columns]')
    if (!cards || !cards.children.length) throw new Error('見本の表かカードがありません')
    const c = cards.getBoundingClientRect(), t = toolbar.getBoundingClientRect(), b = frame.getBoundingClientRect()
    return { left: t.left - b.left, right: b.right - t.right, tableLeft: c.left + parseFloat(getComputedStyle(cards).paddingLeft), tableRight: c.right - parseFloat(getComputedStyle(cards).paddingRight), toolsLeft: t.left, toolsRight: t.right, content: 'cards' }
  }
  const first = table.tHead?.rows[0]?.cells[0] || table.rows[0].cells[0]
  const last = table.tHead?.rows[0]?.cells[table.tHead.rows[0].cells.length - 1] || table.rows[0].cells[table.rows[0].cells.length - 1]
  const b = frame.getBoundingClientRect(), t = toolbar.getBoundingClientRect()
  const f = first.getBoundingClientRect(), l = last.getBoundingClientRect()
  const css = getComputedStyle(toolbar)
  const tableBox = table.getBoundingClientRect()
  const insetTable = body.hasAttribute('data-table-inset')
  return { left: t.left - b.left, right: b.right - t.right,
    tableLeft: insetTable ? tableBox.left : f.left + parseFloat(getComputedStyle(first).paddingLeft),
    tableRight: insetTable ? tableBox.right : l.right - parseFloat(getComputedStyle(last).paddingRight),
    toolsLeft: t.left + parseFloat(css.paddingLeft), toolsRight: t.right - parseFloat(css.paddingRight),
    hasFolders: body.getAttribute('data-list-folders') === 'true' }
}

function kpiGeometry() {
  return [...document.querySelectorAll('[data-kpi-strip] > [data-design-version]')].map(card => {
    const value = card.querySelector('[data-kpi-fit] p')
    const delta = card.querySelector('[data-kpi-delta-slot]')
    if (!value || !delta) return null
    const v = value.getBoundingClientRect(), d = delta.getBoundingClientRect(), c = card.getBoundingClientRect()
    const number = value.querySelector('[data-kpi-number], [data-kpi-value]')?.getBoundingClientRect()
    return { valueRight: Math.max(v.right, number?.right || 0), deltaLeft: d.left, deltaRight: d.right, cardRight: c.right, valueTop: v.top, valueBottom: v.bottom, deltaTop: d.top, deltaBottom: d.bottom, fontSize: parseFloat(getComputedStyle(value.querySelector('[data-kpi-number], [data-kpi-value]')).fontSize) }
  }).filter(Boolean)
}
function checkKpis(rows) {
  assert.ok(rows.length, '前月比を表示するマスがある')
  for (const row of rows) {
    if (row.deltaTop < row.valueBottom && row.deltaBottom > row.valueTop) assert.ok(row.valueRight <= row.deltaLeft + 1, `数字と札の重なり: ${JSON.stringify(row)}`)
    assert.ok(row.fontSize >= 22, `売上の数字を小さくしすぎない: ${row.fontSize}`)
    assert.ok(row.deltaRight <= row.cardRight + 1, `札が隣のマスに出る: ${JSON.stringify(row)}`)
  }
}
async function save(page, name, data) {
  if (!output) return
  mkdirSync(output, { recursive: true })
  writeFileSync(join(output, `${name}.json`), JSON.stringify(data, null, 2) + '\n')
  await page.screenshot({ path: join(output, `${name}.png`), fullPage: true })
}

for (const width of [1152, 1440]) for (const route of routes) test(`一覧の道具の外枠を内側に収め、表の中身とそろえる ${width} ${route}`, async () => {
  const browser = await connectGuardBrowser()
  let page
  try {
    styleDashboardMock('PUT', '/api/dashboard/style', new URLSearchParams(), { style: route.startsWith('/restaurant-test') ? 'restaurant' : 'standard' })
    page = await openPage(browser, { baseUrl, route, width, stable: true, requireSuccess: true, apiFetch: mockFetch })
    const geometry = await page.evaluate(toolbarGeometry)
    assert.ok(geometry.left >= 23 && geometry.right >= 23, JSON.stringify(geometry))
    assert.ok(Math.abs(geometry.toolsLeft - geometry.tableLeft) <= 1, JSON.stringify(geometry))
    assert.ok(Math.abs(geometry.toolsRight - geometry.tableRight) <= 1, JSON.stringify(geometry))
    assert.deepEqual((await page.evaluate(scanEdgeInset)).filter(f => f.text === 'toolbar'), [])
    const overflow = await page.evaluate(scanLayoutOverflow)
    const overlaps = (await page.evaluate(scanLayoutDefects)).filter(f => f.kind === 'overlap')
    const name = route.replaceAll('/', '-').replace(/^-/, '') + '-' + width
    await save(page, name, { route, width, geometry, overflow, overlaps })
    assert.equal(overflow.pageX, false)
    assert.deepEqual(overflow.outOfMain, [])
    assert.deepEqual(overlaps, [])
    // 元の「paddingだけ24・外枠は端まで」の故障を戻すと、同じ実測器が拒否する。
    const fault = await page.addStyleTag({ content: '[data-template-region="toolbar"]{margin-inline:0!important;padding-inline:24px!important}' })
    assert.ok((await page.evaluate(scanEdgeInset)).some(f => f.text === 'toolbar'), '旧構造を検出する')
    await save(page, name + '-fault', { geometry: await page.evaluate(toolbarGeometry) })
    await fault.evaluate(el => el.remove())
    assert.deepEqual((await page.evaluate(scanEdgeInset)).filter(f => f.text === 'toolbar'), [])
  } finally { await page?.close(); await browser.close(); styleDashboardMock('PUT', '/api/dashboard/style', new URLSearchParams(), { style: 'standard' }) }
})

for (const width of [1152, 1440, 1920]) test(`/ops の数と前月比が重ならず数字の読みやすさを保つ ${width}`, async () => {
  const browser = await connectGuardBrowser()
  let page
  try {
    page = await openPage(browser, { baseUrl, route: '/ops/dashboard', width, stable: true, requireSuccess: true, apiFetch: mockFetch })
    const geometry = await page.evaluate(kpiGeometry)
    const overflow = await page.evaluate(scanLayoutOverflow)
    const overlaps = (await page.evaluate(scanLayoutDefects)).filter(f => f.kind === 'overlap')
    await save(page, `ops-${width}`, { geometry, overflow, overlaps })
    checkKpis(geometry)
    assert.equal(overflow.pageX, false)
    assert.deepEqual(overflow.outOfMain, [])
    assert.deepEqual(overlaps, [])
    // cell指定のマスに札の幅を差し引かない以前の構造を再現する。
    const fault = await page.addStyleTag({ content: '[data-kpi-strip] > [data-kpi-presentation="cell"] [data-kpi-fit]{flex-wrap:nowrap!important}[data-kpi-strip] > [data-kpi-presentation="cell"] [data-kpi-fit] > p{container-type:normal!important;min-width:auto!important;flex:1!important}' })
    const broken = await page.evaluate(kpiGeometry)
    await save(page, `ops-${width}-fault`, { geometry: broken })
    if (width === 1152) assert.throws(() => checkKpis(broken), '以前の1152幅での重なりを検出する')
    await fault.evaluate(el => el.remove())
    checkKpis(await page.evaluate(kpiGeometry))
  } finally { await page?.close(); await browser.close(); styleDashboardMock('PUT', '/api/dashboard/style', new URLSearchParams(), { style: 'standard' }) }
})

/*
 * 数の帯の上下は12あけ、帯の影・角を後ろの面（表の白い面・フォルダの列）や親で切らない。
 * 型・共通の置き場ごとに代表の画面を見る（一覧＋フォルダ・一覧のみ・タブの下・作る型・ダッシュボード・
 * 飲食店の枠・運営の頭・設定の箱）。全画面の巡回は kpi-band-gap.mjs。
 */
const bandRoutes = ['/tags', '/templates', '/hq/attention', '/analytics', '/booking/menus?tab=channels', '/', '/restaurant-test/reservations', '/restaurant-test/tables', '/ops/tenants/detail?id=visual-tenant-1', '/ec-commerce?tab=connector']
for (const width of [1152, 1440]) for (const route of bandRoutes) test(`数の帯の上下を12あけ、影・角を隠さない ${width} ${route}`, async () => {
  const browser = await connectGuardBrowser()
  let page
  try {
    styleDashboardMock('PUT', '/api/dashboard/style', new URLSearchParams(), { style: route.startsWith('/restaurant-test') ? 'restaurant' : 'standard' })
    page = await openPage(browser, { baseUrl, route, width, stable: true, requireSuccess: true, apiFetch: mockFetch })
    const bands = await page.evaluate(scanKpiBandGaps, 12)
    await save(page, `kpi-band-${route.replace(/[^a-z0-9]+/gi, '-')}-${width}`, { route, width, bands })
    assert.ok(bands.length > 0, `${route} に数の帯がある`)
    assert.deepEqual(bands.filter(b => b.problems.length), [])
    // 帯の直後は、左のフォルダの列の［〇〇を作る］と右の道具の段の先頭の上端をそろえる（フォルダの列が出る幅だけ）。
    const align = await page.evaluate(scanFolderToolbarAlign)
    if (align) assert.ok(Math.abs(align.diff) <= 1, `左右の上端がずれる: ${JSON.stringify(align)}`)
    if (route === '/tags' && width === 1440) {
      assert.ok(align, 'フォルダの列が出る幅で左右の上端を測る')
      const shifted = await page.addStyleTag({ content: '[data-template-region="folders"]{padding-top:16px!important}' })
      assert.ok(Math.abs((await page.evaluate(scanFolderToolbarAlign)).diff) > 1, '左のフォルダの列だけ4pxずらすと検出する')
      await shifted.evaluate(el => el.remove())
      assert.ok(Math.abs((await page.evaluate(scanFolderToolbarAlign)).diff) <= 1)
    }
    if (route === '/tags') {
      // 帯の下の余白を0に戻す以前の構造では、表の白い面が帯の影と下の角を隠す。
      const fault = await page.addStyleTag({ content: '[data-template-region="stats"]{padding-bottom:0!important}' })
      assert.ok((await page.evaluate(scanKpiBandGaps, 12)).some(b => b.covered), '帯の影を隠す以前の構造を検出する')
      await fault.evaluate(el => el.remove())
      assert.deepEqual((await page.evaluate(scanKpiBandGaps, 12)).filter(b => b.problems.length), [])
    }
  } finally { await page?.close(); await browser.close(); styleDashboardMock('PUT', '/api/dashboard/style', new URLSearchParams(), { style: 'standard' }) }
})

/*
 * お知らせの前後は12（空きすぎも狭すぎも見る）。型・置き場ごとの代表（一覧の段・設定の中身・飲食店の枠・
 * 統括のトップ・友だちの板・数の帯の直後の道具の段）。名前の下の2行目は名前の文字の左端とそろえる。
 * 全画面の巡回は kpi-band-gap.mjs（同じ判定）。
 */
const noticeRoutes = ['/hq/store-comparison', '/line-notifications?tab=failures', '/restaurant-test/menu', '/hq', '/duplicates', '/contents/vars', '/tags?tab=marks', '/hq/members', '/inflow-links', '/booking/menus']
for (const width of [1152, 1440]) for (const route of noticeRoutes) test(`お知らせの前後を12にそろえる ${width} ${route}`, async () => {
  const browser = await connectGuardBrowser()
  let page
  try {
    styleDashboardMock('PUT', '/api/dashboard/style', new URLSearchParams(), { style: route.startsWith('/restaurant-test') ? 'restaurant' : 'standard' })
    page = await openPage(browser, { baseUrl, route, width, stable: true, requireSuccess: true, apiFetch: mockFetch })
    const pairs = await page.evaluate(scanPartGaps)
    await save(page, `notice-gap-${route.replace(/[^a-z0-9]+/gi, '-')}-${width}`, { route, width, pairs })
    assert.ok(pairs.some(p => p.upper === 'notice' || p.lower === 'notice'), `${route} にお知らせと隣の部品がある`)
    assert.deepEqual(partGapProblems(pairs), [])
    assert.deepEqual((await page.evaluate(scanNameSubAlign)).filter(n => Math.abs(n.diff) > 1), [])
    if (['/hq/store-comparison', '/restaurant-test/menu', '/inflow-links', '/booking/menus'].includes(route)) {
      // お知らせが自分で上下12を持つ以前の部品に戻すと、並びのすき間と二重になって空きすぎる。
      const fault = await page.addStyleTag({ content: '[data-design-part="notice"]{margin-block:12px!important}' })
      assert.ok(partGapProblems(await page.evaluate(scanPartGaps)).some(p => p.startsWith('空きすぎ')), '二重のすき間を検出する')
      await fault.evaluate(el => el.remove())
      assert.deepEqual(partGapProblems(await page.evaluate(scanPartGaps)), [])
    }
  } finally { await page?.close(); await browser.close(); styleDashboardMock('PUT', '/api/dashboard/style', new URLSearchParams(), { style: 'standard' }) }
})

/*
 * 題のすぐ下のお知らせは24（下限12・上限24の決まりの中で、全画面を24にそろえた）。型・置き場ごとの代表
 * （飲食店の枠・詳細の板・一覧の数の帯の段・型を使わない古い画面・見出しの閲覧帯）。
 */
const titleNoticeRoutes = ['/restaurant-test/inventory', '/friends/identity-candidates', '/auto-replies', '/updates', '/visual-qa/heading-band']
for (const width of [1152, 1440]) for (const route of titleNoticeRoutes) test(`題とすぐ下のお知らせの間を24にそろえる ${width} ${route}`, async () => {
  const browser = await connectGuardBrowser()
  let page
  try {
    styleDashboardMock('PUT', '/api/dashboard/style', new URLSearchParams(), { style: route.startsWith('/restaurant-test') ? 'restaurant' : 'standard' })
    page = await openPage(browser, { baseUrl, route, width, stable: true, requireSuccess: true, apiFetch: mockFetch })
    const titled = async () => (await page.evaluate(scanPartGaps)).filter(p => p.upper === 'title' && p.lower === 'notice')
    const pairs = await titled()
    await save(page, `title-notice-${route.replace(/[^a-z0-9]+/gi, '-')}-${width}`, { route, width, pairs })
    assert.ok(pairs.length > 0, `${route} に題のすぐ下のお知らせがある`)
    for (const p of pairs) assert.ok(Math.abs(p.gap - 24) <= 1, `題→お知らせが24ではない: ${p.gap}px（${p.lowerWhat}）`)
    assert.deepEqual(partGapProblems(pairs), [])
    if (route === '/restaurant-test/inventory' || route === '/visual-qa/heading-band') {
      // 24 を崩すと、広げても（36）詰めても（8）決まりが拒否する。
      for (const [shift, word] of [['12px', '空きすぎ'], ['-16px', '狭すぎ']]) {
        const fault = await page.addStyleTag({ content: `[data-design-part="notice"]{margin-top:${shift}!important}` })
        assert.ok(partGapProblems(await titled()).some(p => p.startsWith(word)), `題→お知らせの${word}を検出する`)
        await fault.evaluate(el => el.remove())
      }
      assert.deepEqual(partGapProblems(await titled()), [])
    }
  } finally { await page?.close(); await browser.close(); styleDashboardMock('PUT', '/api/dashboard/style', new URLSearchParams(), { style: 'standard' }) }
})
