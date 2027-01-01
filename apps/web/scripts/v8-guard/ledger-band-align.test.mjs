import test from 'node:test'
import assert from 'node:assert/strict'
import { connectGuardBrowser } from './browser-session.mjs'
import { stubApi } from './speed-budget.mjs'
import { mockFetch } from './mock-local.mjs'
import scan from './ledger-band-align-browser.mjs'
import { scanPartGaps } from './kpi-band-gap-browser.mjs'
import { partGapProblems } from './part-gap-rules.mjs'

/* 予約台帳の数の帯：左右の端を下の段（盤＋右の列）と±2pxで合わせる。 */
test('予約台帳の数の帯の左右端は下の段と±2pxで一致する', async () => {
  const browser = await connectGuardBrowser()
  try {
    for (const width of [1152, 1440]) {
      const baseUrl = process.env.V8_GUARD_BASE || 'http://127.0.0.1:4310'
      const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: 'reduce' })
      try {
        await stubApi(page, async (method, path) => {
          const response = await mockFetch(method, path)
          if (new URL(path, 'http://visual-qa.local').pathname !== '/api/dashboard/style') return response
          const body = JSON.parse(response.body)
          body.data.style = 'restaurant'
          body.data.styleSelected = true
          return { ...response, body: JSON.stringify(body) }
        })
        await page.addInitScript(() => {
          for (const [key, value] of Object.entries({ lh_csrf: 'visual-qa-csrf', lh_staff_role: 'owner', lh_staff_name: 'K', lh_staff_permissions: '[]', lh_staff_view_permissions: '[]', lh_selected_account: 'visual-qa-account', lh_auth_selection_cleared: '1' })) localStorage.setItem(key, value)
        })
        const response = await page.goto(new URL('/restaurant-test/reservations', baseUrl).href, { waitUntil: 'domcontentloaded' })
        assert.ok(response?.ok(), `built ledger page must exist (${width})`)
        await page.getByRole('heading', { name: '予約台帳' }).first().waitFor()
        await page.locator('[data-shared-part="kpi-band"]').first().waitFor()
        await page.locator('[role="region"][aria-label$="の時間×卓"]').first().waitFor()
        await page.evaluate(() => document.fonts.ready)
        await page.waitForTimeout(1500)
        const m = await page.evaluate(scan)
        assert.ok(!m.error, `${width}: ${m.error}`)
        assert.ok(Math.abs(m.dLeft) <= 2, `${width}: left drift ${m.dLeft} (band ${m.bandLeft} / lower ${m.lowerLeft})`)
        assert.ok(Math.abs(m.dRight) <= 2, `${width}: right drift ${m.dRight} (band ${m.bandRight} / lower ${m.lowerRight})`)
        /* 故障対照：帯を内側に寄せると、本判定と同じ物差しで検出する。 */
        const fault = await page.evaluate(async () => {
          for (let i = 0; i < 20; i++) {
            const band = document.querySelector('[data-shared-part="kpi-band"]')
            band.style.setProperty('margin-inline', '24px', 'important')
            await new Promise((resolve) => setTimeout(resolve, 100))
            const again = document.querySelector('[data-shared-part="kpi-band"]')
            if (again === band && getComputedStyle(band).marginInlineStart === '24px') break
            if (i === 19) return { dLeft: 0, dRight: 0, stuck: false }
          }
          const band = document.querySelector('[data-shared-part="kpi-band"]').getBoundingClientRect()
          const board = document.querySelector('[role="region"][aria-label$="の時間×卓"]').getBoundingClientRect()
          const nextCard = document.querySelector('[aria-labelledby="rs-next-title"]')
          const side = nextCard ? nextCard.parentElement : null
          let rightRef = board.right
          if (side) {
            const sideRect = side.getBoundingClientRect()
            if (sideRect.width > 0 && getComputedStyle(side).display !== 'none') rightRef = sideRect.right
          }
          return { dLeft: band.left - board.left, dRight: band.right - rightRef, stuck: true }
        })
        assert.ok(fault.stuck, `${width}: fault must stick`)
        assert.ok(Math.abs(fault.dLeft) > 2 || Math.abs(fault.dRight) > 2, `${width}: fault must drift`)
      } finally { await page.close() }
    }
  } finally { await browser.close() }
})

/* 飲食店から切り替えた店で過去の予約台帳・キャンセル待ちを開いたとき、先頭の案内帯の上下に共通のすき間を保つ。 */
test('過去の飲食店予約の案内帯は板の上端から16px・下の見出しと12pxのすき間を保つ', async () => {
  const browser = await connectGuardBrowser()
  try {
    const baseUrl = process.env.V8_GUARD_BASE || 'http://127.0.0.1:4310'
    for (const [route, heading] of [
      ['/restaurant-test/reservations', '予約台帳'],
      ['/restaurant-test/reservations/waitlist', 'キャンセル待ち'],
    ]) {
      for (const width of [1152, 1440]) {
        const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: 'reduce' })
        try {
          await stubApi(page, async (method, path) => {
            const response = await mockFetch(method, path)
            if (new URL(path, 'http://visual-qa.local').pathname !== '/api/restaurant-test/stores') return response
            const body = JSON.parse(response.body)
            body.data.pastRestaurantReadable = true
            return { ...response, body: JSON.stringify(body) }
          })
          await page.route((url) => url.pathname === '/api/dashboard/style', async (apiRoute) => {
            const url = new URL(apiRoute.request().url())
            const response = await mockFetch(apiRoute.request().method(), `${url.pathname}${url.search}`)
            const body = JSON.parse(response.body)
            if (body?.data) {
              body.data.style = 'standard'
              body.data.styleSelected = true
            }
            await apiRoute.fulfill({
              status: response.status,
              contentType: 'application/json; charset=utf-8',
              headers: {
                'Access-Control-Allow-Origin': apiRoute.request().headers().origin ?? 'null',
                'Access-Control-Allow-Credentials': 'true',
              },
              body: JSON.stringify(body),
            })
          })
          await page.addInitScript(() => {
            sessionStorage.setItem('lh_auth_selection_cleared', '1')
            for (const [key, value] of Object.entries({ lh_csrf: 'visual-qa-csrf', lh_staff_role: 'owner', lh_staff_name: '見本', lh_staff_permissions: '[]', lh_staff_view_permissions: '[]', lh_selected_account: 'visual-qa-account', lh_auth_selection_cleared: '1' })) localStorage.setItem(key, value)
          })
          const response = await page.goto(new URL(route, baseUrl).href, { waitUntil: 'domcontentloaded' })
          assert.ok(response?.ok(), `built page must exist (${route} ${width})`)
          await page.locator('[data-past-restaurant-notice] [data-design-part="notice"]').waitFor()
          await page.getByRole('heading', { name: heading, exact: true }).first().waitFor()
          await page.locator('[data-kpi-strip]').first().waitFor()
          await page.evaluate(() => document.fonts.ready)
          const gaps = await page.evaluate(() => {
            const main = document.querySelector('main')
            const notice = document.querySelector('[data-past-restaurant-notice] [data-design-part="notice"]')
            const title = main.querySelector('h1')
            const mr = main.getBoundingClientRect()
            const nr = notice.getBoundingClientRect()
            const tr = title.getBoundingClientRect()
            return {
              above: Math.round((nr.top - (mr.top + main.clientTop)) * 10) / 10,
              below: Math.round((tr.top - nr.bottom) * 10) / 10,
            }
          })
          assert.ok(Math.abs(gaps.above - 16) <= 1, `${route} ${width}: expected 16px above notice, got ${gaps.above}px`)
          assert.ok(Math.abs(gaps.below - 12) <= 1, `${route} ${width}: expected 12px below notice, got ${gaps.below}px`)
          const problems = partGapProblems(await page.evaluate(scanPartGaps)).filter((p) => p.includes('いまのスタイルは標準です'))
          assert.deepEqual(problems, [], `${route} ${width}: ${problems.join(', ')}`)
          /* 故障対照：帯の下余白を消すと、同じ物差しが狭すぎとして検出する。 */
          const fault = await page.evaluate(async () => {
            for (let i = 0; i < 20; i++) {
              const wrapper = document.querySelector('[data-past-restaurant-notice]')
              if (wrapper) wrapper.style.setProperty('margin-bottom', '0px', 'important')
              await new Promise((resolve) => setTimeout(resolve, 100))
              const again = document.querySelector('[data-past-restaurant-notice]')
              if (again && again === wrapper && getComputedStyle(again).marginBottom === '0px') {
                const main = document.querySelector('main')
                const notice = again.querySelector('[data-design-part="notice"]').getBoundingClientRect()
                const title = main.querySelector('h1').getBoundingClientRect()
                const gap = Math.round((title.top - notice.bottom) * 10) / 10
                again.style.removeProperty('margin-bottom')
                return { stuck: true, gap }
              }
            }
            return { stuck: false, gap: 12 }
          })
          const faultProblems = partGapProblems([{ upper: 'notice', lower: 'title', gap: fault.gap, upperWhat: 'notice', lowerWhat: 'title' }])
          assert.ok(fault.stuck, `${route} ${width}: fault must stick`)
          assert.ok(fault.gap < 11 && faultProblems.length > 0, `${route} ${width}: fault must shrink gap below 11px, got ${fault.gap}px`)
        } finally { await page.close() }
      }
    }
  } finally { await browser.close() }
})
