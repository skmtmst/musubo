import test from 'node:test'
import assert from 'node:assert/strict'
import { connectGuardBrowser } from './browser-session.mjs'
import { openPage } from './browser-env.mjs'

function assertWizardFooterAtBottom(metrics, label) {
  assert.equal(metrics.footerPosition, 'static', `${label}: wizard footer must be static`)
  assert.equal(metrics.barPosition, 'static', `${label}: wizard sticky-bar must be static`)
  assert.equal(['auto', 'scroll'].includes(metrics.bodyOverflowY), false, `${label}: wizard body must not trap scroll`)
  assert.ok(metrics.mainScrollTop > 0, `${label}: main must scroll`)
  assert.ok(metrics.scrolledFooterTop < metrics.initialFooterTop - 10, `${label}: footer must scroll with page`)
  assert.equal(metrics.belowMarker, true, `${label}: footer must sit below body without overlap`)
  assert.ok(metrics.footerMarginBottom <= 28, `${label}: footer bottom margin must be compact (<= 28px), got ${metrics.footerMarginBottom}`)
}

test('LINE接続の操作帯は画面下に浮かずページ末尾にあり、本文と重ならず最後まで送れる', async () => {
  const browser = await connectGuardBrowser()
  try {
    for (const width of [1152, 1440]) {
      const baseUrl = process.env.V8_GUARD_URL || process.env.V8_GUARD_BASE || 'http://127.0.0.1:4310'
      const page = await openPage(browser, { baseUrl, route: '/accounts/new', width, height: 900, stable: true })
      try {
        await page.getByRole('group', { name: 'お店のLINE公式アカウントはありますか？' }).getByRole('radio', { name: 'はい' }).check()
        await page.getByRole('group', { name: 'いまの友だちを、musuboでもそのまま使いますか？' }).getByRole('radio', { name: 'いいえ' }).check()
        await page.getByRole('group', { name: 'LINEの配信ツールを、ほかに使っていますか？' }).getByRole('radio', { name: 'いいえ' }).check()
        await page.getByRole('button', { name: 'LINE接続へ進む', exact: true }).click()
        const body = page.locator('[data-page-template="wizard"] > [data-template-region="body"]')
        const footer = page.locator('[data-page-template="wizard"] > [data-template-region="footer"]')
        await body.locator('[data-connection-input="1"]').waitFor()
        // 内容が長くなる場合もページ末尾の操作帯が本文へ重ならず、main で末尾まで送れることを確かめる。
        await body.evaluate(element => { const marker = document.createElement('div'); marker.dataset.clearanceProbe = ''; marker.style.cssText = 'height:800px;flex:none'; element.append(marker) })
        const measure = async () => page.evaluate(() => {
          const main = document.querySelector('main#main-content')
          const body = document.querySelector('[data-page-template="wizard"] > [data-template-region="body"]')
          const footer = document.querySelector('[data-page-template="wizard"] > [data-template-region="footer"]')
          const bar = footer.querySelector('[data-shared-part="sticky-bar"]')
          const marker = body.querySelector('[data-clearance-probe]')
          main.scrollTop = 0
          const initialFooterTop = footer.getBoundingClientRect().top
          main.scrollTop = main.scrollHeight
          const mRect = marker.getBoundingClientRect()
          const fRect = footer.getBoundingClientRect()
          const footerStyle = getComputedStyle(footer)
          return {
            footerPosition: footerStyle.position,
            footerMarginBottom: Number.parseFloat(footerStyle.marginBottom) || 0,
            barPosition: getComputedStyle(bar).position,
            bodyOverflowY: getComputedStyle(body).overflowY,
            mainScrollTop: main.scrollTop,
            scrolledFooterTop: fRect.top,
            initialFooterTop,
            belowMarker: fRect.top >= mRect.bottom - 2,
          }
        })
        const ok = await measure()
        assertWizardFooterAtBottom(ok, `${width}`)

        // 故障対照: sticky で画面下に浮かせた場合は同じ見張り関数が必ず失敗し、戻すと回復する。
        const fault = await page.addStyleTag({ content: '[data-page-template="wizard"] > [data-template-region="footer"] { position: sticky !important; bottom: 0 !important; }' })
        const broken = await measure()
        assert.throws(() => assertWizardFooterAtBottom(broken, `${width}-fault`), /wizard footer must be static/)
        await fault.evaluate(element => element.remove())
        const restored = await measure()
        assertWizardFooterAtBottom(restored, `${width}-restored`)
        assert.ok(await footer.isVisible())
      } finally { await page.close() }
    }
  } finally { await browser.close() }
})
