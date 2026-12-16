import test from 'node:test'
import assert from 'node:assert/strict'
import { connectGuardBrowser } from './browser-session.mjs'
import { openPage } from './browser-env.mjs'
import { stubApi } from './speed-budget.mjs'
import { mockFetch } from './mock-local.mjs'

/* 友だち一覧：見出しの星と各行の星（注目オン・オフ・閲覧のみ）の中心 x を ±1px でそろえる。 */
for (const width of [1440, 1152]) for (const role of ['owner', 'viewer']) {
  test(`友だち一覧の見出しの星と行の星の横位置がそろう ${width} ${role}`, async () => {
    const browser = await connectGuardBrowser()
    let page
    try {
      const adapter = {
        newPage: async (options) => {
          const nextPage = await browser.newPage(options)
          await stubApi(nextPage, async (method, path) => {
            const response = await mockFetch(method, path)
            const pathname = path.split('?')[0]
            if (['/api/staff/me', '/api/auth/session'].includes(pathname)) {
              const body = JSON.parse(response.body)
              body.data = { ...body.data, role, readOnly: role === 'viewer', roleBundle: role === 'viewer' ? 'view_only' : 'admin', permissionKeys: [] }
              return { ...response, body: JSON.stringify(body) }
            }
            if (method === 'GET' && pathname === '/api/friends') {
              const body = JSON.parse(response.body)
              if (Array.isArray(body.data?.items) && body.data.items.length >= 2) {
                body.data.items = body.data.items.map((item, index) => ({
                  ...item,
                  metadata: { ...(item.metadata ?? {}), __attention: index === 0 ? '1' : null },
                }))
              }
              return { ...response, body: JSON.stringify(body) }
            }
            return response
          })
          return nextPage
        },
      }
      page = await openPage(adapter, {
        baseUrl: process.env.V8_GUARD_BASE || 'http://127.0.0.1:4310',
        route: '/friends',
        width,
        stable: true,
        requireSuccess: true,
      })
      await page.waitForFunction((expected) => localStorage.getItem('lh_staff_role') === expected, role)
      await page.locator('[data-design="V8FriendTable"] tbody tr[data-friend-row]').first().waitFor()
      if (role === 'viewer') {
        await page.locator('[data-design="V8FriendTable"] td[data-column-kind="star"] [title="注目"]').first().waitFor()
      } else {
        await page.locator('[data-design="V8FriendTable"] td[data-column-kind="star"] [data-part="attention-star"][aria-pressed="true"]').first().waitFor()
      }

      const measured = await page.evaluate((currentRole) => {
        const table = document.querySelector('[data-design="V8FriendTable"]')
        const headerStar = table?.querySelector('thead svg[aria-label="注目"]')
        if (!table || !headerStar) throw new Error('友だち一覧の見出しの星が見つかりません')
        const hRect = headerStar.getBoundingClientRect()
        const headerCenterX = (hRect.left + hRect.right) / 2
        const rows = [...table.querySelectorAll('tbody tr[data-friend-row]')].map((row, index) => {
          const cell = row.querySelector('td[data-column-kind="star"]')
          const button = cell?.querySelector('[data-part="attention-star"]')
          const svg = cell?.querySelector('svg')
          if (!svg) return { index, present: false, pressed: null, deltaX: null }
          const r = svg.getBoundingClientRect()
          const centerX = (r.left + r.right) / 2
          return {
            index,
            present: true,
            pressed: button ? button.getAttribute('aria-pressed') : 'static',
            centerX,
            deltaX: Number((centerX - headerCenterX).toFixed(2)),
          }
        })
        return { role: currentRole, headerCenterX: Number(headerCenterX.toFixed(2)), rows }
      }, role)

      const withStar = measured.rows.filter((row) => row.present)
      assert.ok(withStar.length > 0, `行の星が1件も見つかりません: ${JSON.stringify(measured)}`)
      if (role === 'owner') {
        assert.ok(withStar.some((row) => row.pressed === 'true'), `注目オンの行がありません: ${JSON.stringify(measured)}`)
        assert.ok(withStar.some((row) => row.pressed === 'false'), `注目オフの行がありません: ${JSON.stringify(measured)}`)
      } else {
        assert.ok(withStar.some((row) => row.pressed === 'static'), `閲覧のみの注目行がありません: ${JSON.stringify(measured)}`)
      }
      for (const row of withStar) {
        assert.ok(
          Math.abs(row.deltaX) <= 1,
          `見出しの星と行 ${row.index}（${row.pressed}）の星の中心 x の差は 1px 以内（実測 ${row.deltaX}px）: ${JSON.stringify(measured)}`,
        )
      }
    } finally {
      await page?.close()
      await browser.close()
    }
  })
}
