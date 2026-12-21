import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { connectGuardBrowser } from './browser-session.mjs'

import { stubApi } from './speed-budget.mjs'
import { mockFetch } from './mock-local.mjs'

const base = process.env.V8_GUARD_BASE || 'http://127.0.0.1:4310'
const output = process.env.LEDGER_SHOTS

test('予約台帳は卓なし・空き卓・予約ありを区別し、空き卓から予約へ進める', async () => {
  const browser = await connectGuardBrowser()
  try {
    if (output) await mkdir(output, { recursive: true })
    for (const width of [1440, 1152]) {
      for (const state of ['no-tables', 'no-reservations', 'reserved']) {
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
          await stubApi(page, async (method, path) => {
            const response = await mockFetch(method, path)
            const body = JSON.parse(response.body)
            const pathname = new URL(path, 'http://visual-qa.local').pathname
            if (pathname === '/api/dashboard/style') {
              body.data.style = 'restaurant'
              body.data.styleSelected = true
            }
            if (pathname.startsWith('/api/restaurant-test/')) {
              if (state !== 'reserved' && pathname.endsWith('/snapshot')) {
                body.data.reservations = []
                body.data.reservationTotal = 0
                if (state === 'no-tables') body.data.tables = []
              }
              if (state !== 'reserved' && pathname.endsWith('/reservations/day')) body.data.reservations = []
              if (state === 'no-tables' && pathname.endsWith('/floors')) body.data = body.data.map(floor => ({ ...floor, tables: [] }))
            }
            return { ...response, body: JSON.stringify(body) }
          })
          await page.goto(`${base}/restaurant-test/reservations`, { waitUntil: 'networkidle' })
          await page.locator('[data-reservation-board]').waitFor()
          await page.evaluate(() => document.fonts.ready)
          if (state === 'no-tables') {
            await page.getByText('卓がまだ設定されていません', { exact: true }).waitFor()
            assert.equal(await page.getByRole('link', { name: '座席・卓を設定する', exact: true }).getAttribute('href'), '/restaurant-test/tables')
          } else if (state === 'no-reservations') {
            const slot = page.getByRole('button', { name: /T1 2名 18:00に予約を入れる/ })
            assert.ok((await slot.textContent()).includes('＋'), '空きマスの予約操作に＋を出す')
            await slot.focus()
            await page.waitForFunction(() => document.activeElement?.hasAttribute('data-booking-add') && getComputedStyle(document.activeElement).opacity === '1')
            assert.equal(await slot.evaluate(node => getComputedStyle(node).opacity), '1')
            await slot.blur()
            await slot.hover()
            await page.waitForFunction(() => [...document.querySelectorAll('[data-booking-add]')].some(node => node.matches(':hover') && getComputedStyle(node).opacity === '1'))
            assert.equal(await slot.evaluate(node => getComputedStyle(node).opacity), '1')
          } else assert.ok(await page.locator('[data-booking-state]').count() > 0)
          const size = await page.evaluate(() => ({ content: document.documentElement.scrollWidth, width: innerWidth }))
          assert.ok(size.content <= size.width, `${state}/${width}: horizontal overflow`)
          if (output) await page.screenshot({ path: resolve(output, `${state}-${width}.png`), fullPage: true })
          if (state === 'no-reservations') {
            await page.getByRole('button', { name: /T1 2名 18:00に予約を入れる/ }).click()
            // A09/A10：空きマスからも主ボタンと同じ「予約を入れる」窓を開き、押したマスの時刻と卓が入っている。
            const dialog = page.getByRole('dialog', { name: '予約を入れる' })
            await dialog.waitFor()
            // 時刻は入力欄の値、卓は選んだ項目の文字で出るので、両方を合わせて見る。
            const text = await dialog.evaluate(el => `${el.textContent} ${[...el.querySelectorAll('input')].map(input => input.value).join(' ')}`)
            assert.match(text, /18\s*:\s*00/, '押したマスの時刻が入っている')
            assert.match(text, /T1・2人卓/, '押したマスの卓が入っている')
          }
        } finally { await page.close() }
      }
    }
  } finally { await browser.close() }
})

// 数値0だけで予約時の料金種別を失わず、短い料金表示を1行に収める。
test('予約管理の料金はお問い合わせ・無料・通常料金を一覧と右の小窓で区別し、折り返さない', async () => {
  const { openPage } = await import('./browser-env.mjs')
  const { BOOKING_REQUESTS } = await import('../../../../scripts/visual-qa/fixtures.mjs')
  const cases = [
    { mode: 'inquiry', price: 0, label: 'お問い合わせ' },
    { mode: 'free', price: 0, label: '無料' },
    { mode: 'fixed', price: 8400, label: '¥8,400' },
  ]
  const requests = cases.map(item => ({ ...BOOKING_REQUESTS[0], id: `price-${item.mode}`, friend_name: `料金確認 ${item.mode}`, price_at_booking: item.price, menu_snapshot_json: JSON.stringify({ price_mode: item.mode }), status: 'confirmed' }))
  const browser = await connectGuardBrowser()
  try {
    for (const width of [1440, 1152]) {
      const page = await openPage(browser, { baseUrl: base, route: '/booking/bookings?view=list&status=all', width, stable: true, requireSuccess: true, apiFetch: async (method, path) => {
        const response = await mockFetch(method, path)
        return method === 'GET' && new URL(path, 'http://fixture.local').pathname === '/api/booking/admin/requests'
          ? { ...response, status: 200, body: JSON.stringify({ requests, total: requests.length }) }
          : response
      } })
      try {
        await page.locator('main tbody tr').first().waitFor()
        for (const item of cases) {
          const row = page.locator('main tbody tr').filter({ hasText: `料金確認 ${item.mode}` })
          const cell = row.locator('td').nth(5)
          assert.equal((await cell.innerText()).trim(), item.label)
          const shape = await cell.evaluate(el => {
            const range = document.createRange(); range.selectNodeContents(el)
            const boxes = [...range.getClientRects()].filter(r => r.width > 0 && r.height > 0), cell = el.getBoundingClientRect()
            return { lines: new Set(boxes.map(r => Math.round(r.top))).size, inside: boxes.every(r => r.left >= cell.left && r.right <= cell.right) }
          })
          assert.equal(shape.lines, 1, `${width}/${item.mode}: 料金は1行`)
          assert.ok(shape.inside, `${width}/${item.mode}: 列からはみ出さない`)
          await row.locator('td').first().click()
          const drawer = page.getByRole('dialog')
          await drawer.waitFor()
          assert.ok((await drawer.getByText('料金', { exact: true }).locator('..').innerText()).includes(item.label))
          await drawer.getByRole('button', { name: '閉じる', exact: true }).click()
          await drawer.waitFor({ state: 'hidden' })
        }
      } finally { await page.close() }
    }
  } finally { await browser.close() }
})
