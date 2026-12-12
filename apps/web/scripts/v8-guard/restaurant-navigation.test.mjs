import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { connectGuardBrowser } from './browser-session.mjs'
import { stubApi } from './speed-budget.mjs'
import { mockFetch } from './mock-local.mjs'

const base = process.env.V8_GUARD_BASE || 'http://127.0.0.1:4310'
const output = process.env.LEDGER_SHOTS
const screens = [
  ['reservations', '予約台帳'],
  ['tables', '座席・卓管理'],
  ['inventory', '予約枠・在庫'],
]

test('飲食店3画面は共通タブなしで左メニューと画面内の行き先から移動できる', async () => {
  const browser = await connectGuardBrowser()
  try {
    if (output) await mkdir(output, { recursive: true })
    for (const width of [1440, 1152]) {
      const page = await browser.newPage({ viewport: { width, height: 1000 }, reducedMotion: 'reduce' })
      try {
        await page.addInitScript(() => {
          const NativeDate = Date
          window.Date = class extends NativeDate {
            constructor(...args) { super(...(args.length ? args : ['2026-10-01T03:00:00.000Z'])) }
            static now() { return new NativeDate('2026-10-01T03:00:00.000Z').getTime() }
          }
          for (const [key, value] of Object.entries({ lh_csrf: 'visual-qa-csrf', lh_staff_role: 'owner', lh_staff_name: 'K', lh_staff_permissions: '[]', lh_staff_view_permissions: '[]', lh_selected_account: 'visual-qa-account', lh_auth_selection_cleared: '1' })) localStorage.setItem(key, value)
        })
        let hasActiveTables = true
        await stubApi(page, async (method, path) => {
          const response = await mockFetch(method, path)
          const pathname = new URL(path, base).pathname
          if (pathname === '/api/dashboard/style') {
            const body = JSON.parse(response.body)
            body.data.style = 'restaurant'
            body.data.styleSelected = true
            return { ...response, body: JSON.stringify(body) }
          }
          if (pathname === '/api/restaurant-test/snapshot' && !hasActiveTables) {
            const body = JSON.parse(response.body)
            body.data.tables = body.data.tables.map(table => ({ ...table, is_active: 0 }))
            return { ...response, body: JSON.stringify(body) }
          }
          return response
        })
        for (const [route, title] of screens) {
          await page.goto(`${base}/restaurant-test/${route}`, { waitUntil: 'networkidle' })
          await page.getByRole('heading', { name: title, exact: true }).waitFor()
          await page.evaluate(() => document.fonts.ready)
          assert.equal(await page.getByRole('tablist', { name: '店の中の画面' }).count(), 0)
          for (const [target, label] of screens) {
            const link = page.locator('aside').getByRole('link', { name: label, exact: true })
            assert.equal(await link.getAttribute('href'), `/restaurant-test/${target}`)
          }
          const size = await page.evaluate(() => ({ content: document.documentElement.scrollWidth, width: innerWidth }))
          assert.ok(size.content <= size.width, `${route}/${width}: horizontal overflow`)
          if (output) await page.screenshot({ path: resolve(output, `${route}-${width}.png`), fullPage: true })
        }
        await page.getByRole('heading', { name: '営業日の基本配分', exact: true }).waitFor()
        await page.getByRole('button', { name: '基本配分をまとめて変更', exact: true }).waitFor()
        await page.locator('aside').getByRole('link', { name: '座席・卓管理', exact: true }).click()
        await page.waitForURL('**/restaurant-test/tables')
        await page.getByRole('heading', { name: '座席・卓管理', exact: true }).waitFor()

        hasActiveTables = false
        await page.goto(`${base}/restaurant-test/inventory`, { waitUntil: 'networkidle' })
        await page.getByText('有効な卓がありません。座席・卓管理で卓を有効にしてください。').waitFor()
        await page.getByRole('link', { name: '座席・卓管理で変更する →', exact: true }).click()
        await page.waitForURL('**/restaurant-test/tables')
        await page.getByRole('heading', { name: '座席・卓管理', exact: true }).waitFor()
        await page.locator('aside').getByRole('link', { name: '予約台帳', exact: true }).click()
        await page.waitForURL('**/restaurant-test/reservations')
        await page.getByRole('heading', { name: '予約台帳', exact: true }).waitFor()
      } finally { await page.close() }
    }
  } finally { await browser.close() }
})

const conflictOutput = process.env.V8_GUARD_ARTIFACT_DIR
for (const width of [1024, 1152, 1440, 1920]) test(`予約変更の重なりから空き卓を選び直せる・空きなしも分かる（${width}）`, async () => {
  const browser = await connectGuardBrowser()
  const page = await browser.newPage({ viewport: { width, height: 1000 }, reducedMotion: 'reduce' })
  page.setDefaultTimeout(20_000)
  try {
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.addInitScript(() => {
      const NativeDate = Date
      window.Date = class extends NativeDate {
        constructor(...args) { super(...(args.length ? args : ['2026-10-01T03:00:00.000Z'])) }
        static now() { return new NativeDate('2026-10-01T03:00:00.000Z').getTime() }
      }
      for (const [key, value] of Object.entries({ lh_csrf: 'visual-qa-csrf', lh_staff_role: 'owner', lh_staff_name: 'K', lh_staff_permissions: '[]', lh_staff_view_permissions: '[]', lh_selected_account: 'visual-qa-account', lh_auth_selection_cleared: '1' })) localStorage.setItem(key, value)
    })
    const snapshot = JSON.parse((await mockFetch('GET', '/api/restaurant-test/snapshot')).body).data
    const target = snapshot.reservations.find(r => r.id === 'rsv-2')
    const candidate = snapshot.tables.find(t => t.id === 'tbl-4')
    const candidates = [candidate, ...Array.from({ length: 5 }, (_, index) => ({ ...candidate, id: `candidate-${index}`, code: `T-${100 + index}`, label: '窓側の4人テーブル' }))]
    snapshot.tables.push(...candidates.slice(1))
    let empty = false, accept = false
    const queries = [], patches = []
    page.on('request', request => { if (request.method() === 'PATCH' && request.url().includes('/reservations/')) patches.push(request.postDataJSON()) })
    await stubApi(page, async (method, path) => {
      const url = new URL(path, base)
      if (url.pathname === '/api/restaurant-test/snapshot') return { status: 200, body: JSON.stringify({ success: true, data: { ...snapshot, reservations: [target], reservationTotal: 1 } }) }
      if (method === 'PATCH' && url.pathname === '/api/restaurant-test/reservations/rsv-2') return { status: accept ? 200 : 409, body: JSON.stringify(accept ? { success: true, data: { id: target.id, version: 2 } } : { success: false, code: 'table_conflict', error: '同じ卓に重なる時間の予約があります' }) }
      if (url.pathname === '/api/restaurant-test/availability') {
        queries.push(Object.fromEntries(url.searchParams))
        return { status: 200, body: JSON.stringify({ success: true, data: { storeId: target.store_id, startsAt: target.starts_at, endsAt: target.ends_at, guestCount: 2, tables: empty ? [] : candidates.map(table => ({ id: table.id, label: table.label, minCapacity: table.min_capacity, maxCapacity: table.max_capacity })) } }) }
      }
      return mockFetch(method, path)
    })
    await page.goto(`${base}/restaurant-test/reservations?date=2026-10-01`, { waitUntil: 'networkidle' })
    await page.getByRole('heading', { name: '予約台帳', exact: true }).waitFor()
    await page.getByRole('button', { name: '一覧', exact: true }).click()
    const row = page.getByRole('row').filter({ has: page.getByRole('button', { name: target.customer_name, exact: true }) }).first()
    await row.getByRole('button', { name: `${target.customer_name}のその他操作` }).click()
    await page.getByRole('menuitem', { name: '変更', exact: true }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('お客様名', { exact: true }).fill('入力を残す見本')
    await dialog.getByRole('button', { name: '保存する', exact: true }).click()
    await dialog.getByText('空いている卓', { exact: true }).waitFor()
    assert.equal(queries[0].excludeReservationId, target.id)
    assert.equal(queries[0].storeId, target.store_id)
    assert.equal(await dialog.getByLabel('お客様名', { exact: true }).inputValue(), '入力を残す見本')
    assert.equal(await dialog.getByLabel('卓', { exact: true }).getAttribute('aria-invalid'), 'true')
    const layout = await dialog.evaluate(node => {
      const control = node.querySelector('[aria-label="卓"]'), reason = node.querySelector('#rs-table-conflict')
      const row = node.querySelector('[data-dialog-form-layout="actions"]')
      const rect = element => { const r = element.getBoundingClientRect(); return { left:r.left, top:r.top, bottom:r.bottom, right:r.right } }
      return { control:rect(control), reason:rect(reason), row:rect(row), buttons:[...row.querySelectorAll('button')].map(rect), sameField:control.closest('[data-form-requirement]') === reason.closest('[data-form-requirement]') }
    })
    assert.ok(layout.sameField && layout.reason.top >= layout.control.bottom && layout.reason.left >= layout.control.left - 1, JSON.stringify(layout))
    assert.ok(Math.abs(layout.buttons[0].top - layout.buttons[1].top) <= 1, 'multiple candidates must share a row')
    assert.ok(Math.abs(layout.buttons[0].left - layout.row.left) <= 1, 'candidates must align left')
    assert.ok(layout.buttons.some(button => button.top > layout.buttons[0].top + 1), 'additional candidates must wrap')
    const bounds = await dialog.evaluate(node => ({ right: node.getBoundingClientRect().right, left: node.getBoundingClientRect().left, overflow: node.scrollWidth > node.clientWidth, pageOverflow: document.documentElement.scrollWidth > innerWidth }))
    assert.ok(bounds.left >= 0 && bounds.right <= width && !bounds.overflow && !bounds.pageOverflow, JSON.stringify(bounds))
    if (conflictOutput) { await mkdir(conflictOutput, { recursive: true }); await page.screenshot({ path: resolve(conflictOutput, `table-conflict-${width}.png`) }) }
    empty = true
    await dialog.getByRole('button', { name: '保存する', exact: true }).click()
    await dialog.getByText('この時間に空いている卓はありません').waitFor()
    if (conflictOutput) await page.screenshot({ path: resolve(conflictOutput, `table-conflict-empty-${width}.png`) })
    empty = false
    await dialog.getByRole('button', { name: '保存する', exact: true }).click()
    await dialog.getByRole('button', { name: `${candidate.code}・${candidate.label}`, exact: true }).click()
    accept = true
    await dialog.getByRole('button', { name: '保存する', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(patches.at(-1).tableId, candidate.id)
    assert.equal(patches.at(-1).customerName, '入力を残す見本')
    assert.deepEqual(errors, [])
  } catch (error) {
    if (conflictOutput) {
      await mkdir(conflictOutput, { recursive: true })
      await page.screenshot({ path: resolve(conflictOutput, `table-conflict-failed-${width}.png`) })
    }
    console.error(await page.locator('body').innerText())
    throw error
  } finally { await page.close(); await browser.close() }
})
