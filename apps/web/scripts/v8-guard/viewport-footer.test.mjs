import test from 'node:test'
import assert from 'node:assert/strict'
import { connectGuardBrowser } from './browser-session.mjs'
import { stubApi } from './speed-budget.mjs'
import { mockFetch } from './mock-local.mjs'
import scan from './viewport-footer-browser.mjs'

test('保存帯付きの在庫は画面下に浮かずページ末尾に置き、浮かせ・閉じ込め・重なりの故障を検出して復元する', async () => {
  const browser = await connectGuardBrowser()
  try {
    for (const [width, height] of [[1152, 900], [1440, 900], [1024, 900], [1152, 600]]) {
      const baseUrl = process.env.V8_GUARD_URL || process.env.V8_GUARD_BASE || 'http://127.0.0.1:4310'
      const page = await browser.newPage({ viewport: { width, height }, reducedMotion: 'reduce' })
      try {
        await stubApi(page, mockFetch)
        await page.addInitScript(() => {
          for (const [key, value] of Object.entries({ lh_csrf: 'visual-qa-csrf', lh_staff_role: 'owner', lh_staff_name: 'K', lh_staff_permissions: '[]', lh_staff_view_permissions: '[]', lh_selected_account: 'visual-qa-account', lh_auth_selection_cleared: '1' })) localStorage.setItem(key, value)
        })
        const response = await page.goto(new URL('/restaurant-test/inventory', baseUrl).href)
        assert.ok(response?.ok(), 'built inventory must exist')
        await page.getByRole('switch', { name: '月曜日に予約を受ける', exact: true }).click()
        await page.getByRole('button', { name: '開ける時間を保存', exact: true }).waitFor()
        const frame = page.locator('main#main-content > [data-design-shell] > [data-page-template="restaurant"][data-standalone][data-has-footer]')
        await frame.locator('button[data-part="row-name"]').first().waitFor()
        await page.evaluate(() => document.fonts.ready)
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
        assert.equal(await frame.count(), 1)
        assert.deepEqual(await page.evaluate(scan), [])

        // 本文ではなく main 全体がスクロールし、保存帯はページ末尾として一緒に動くこと。
        const scrollState = await frame.evaluate(element => {
          const main = element.parentElement.parentElement
          const body = element.querySelector(':scope > [data-template-region="body"]')
          const footer = element.querySelector(':scope > [data-template-region="footer"]')
          main.scrollTop = 0
          const initialFooterTop = footer.getBoundingClientRect().top
          const mainScrollable = main.scrollHeight > main.clientHeight + 1
          main.scrollTop = Math.min(240, main.scrollHeight - main.clientHeight)
          const scrolledFooterTop = footer.getBoundingClientRect().top
          const mainScroll = main.scrollTop
          const bodyScroll = body.scrollTop
          main.scrollTop = 0
          return { mainScrollable, mainScroll, bodyScroll, initialFooterTop, scrolledFooterTop, style: element.getAttribute('style') }
        })
        assert.ok(scrollState.mainScrollable && scrollState.mainScroll > 0, `${width}x${height}: main must scroll`)
        assert.equal(scrollState.bodyScroll, 0, `${width}x${height}: body must not trap scroll`)
        assert.ok(scrollState.scrolledFooterTop < scrollState.initialFooterTop - 10, `${width}x${height}: footer must scroll with page instead of floating`)
        assert.deepEqual(await page.evaluate(scan), [])

        // 故障対照1: position: sticky で下に浮かせた場合に検出する。
        const floatFaultTag = await page.addStyleTag({ content: '[data-template-region="footer"], [data-shared-part="sticky-bar"] { position: sticky !important; bottom: 0 !important; }' })
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
        const floatFault = await page.evaluate(scan)
        assert.ok(floatFault.some(finding => finding.kind === 'viewport-footer-floating'), 'same guard must reject floating sticky footer')
        await floatFaultTag.evaluate(el => el.remove())
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
        assert.deepEqual(await page.evaluate(scan), [])

        // 故障対照2: 本文内スクロールに閉じ込めた場合に検出する。
        const trapFaultTag = await page.addStyleTag({ content: '[data-page-template="restaurant"][data-has-footer] > [data-template-region="body"] { overflow-y: auto !important; }' })
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
        const trapFault = await page.evaluate(scan)
        assert.ok(trapFault.some(finding => finding.kind === 'viewport-footer-body-trap'), 'same guard must reject internal body scroll trapping footer')
        await trapFaultTag.evaluate(el => el.remove())
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
        assert.deepEqual(await page.evaluate(scan), [])

        // 故障対照3: 保存帯が本文へ重なった場合に検出する。
        const footer = frame.locator(':scope > [data-template-region="footer"]')
        const footerStyle = await footer.getAttribute('style')
        await footer.evaluate(element => element.style.setProperty('transform', `translateY(-${element.getBoundingClientRect().height}px)`, 'important'))
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
        const overlapFault = await page.evaluate(scan)
        assert.ok(overlapFault.some(finding => finding.kind === 'viewport-footer-body-overlap'), 'same guard must reject a footer moved over body controls')
        await footer.evaluate((element, style) => { if (style === null) element.removeAttribute('style'); else element.setAttribute('style', style) }, footerStyle)
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
        assert.deepEqual(await page.evaluate(scan), [])

        // 未保存の変更がある状態で離れようとすると確認窓が出る。
        await page.locator('a[href="/restaurant-test/reservations"]:visible').first().click()
        const dialog = page.getByRole('dialog', { name: '保存していない変更があります' })
        await dialog.waitFor()
        await dialog.getByRole('button', { name: '編集を続ける' }).click()
        await page.getByRole('button', { name: '開ける時間を保存', exact: true }).waitFor()
      } finally { await page.close() }
    }
  } finally { await browser.close() }
})
