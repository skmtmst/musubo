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

function measureFooterAtBottom(footerSelector, barSelector) {
  const main = document.querySelector('main#main-content')
  const body = document.querySelector('[data-page-template="wizard"] > [data-template-region="body"]')
  const footer = document.querySelector(footerSelector)
  const bar = barSelector ? footer?.querySelector(barSelector) : footer?.firstElementChild
  const marker = document.querySelector('[data-clearance-probe]')
  if (!main || !body || !footer || !bar || !marker) {
    throw new Error(`missing elements for ${footerSelector}: main=${Boolean(main)} body=${Boolean(body)} footer=${Boolean(footer)} bar=${Boolean(bar)} marker=${Boolean(marker)}`)
  }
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
        const connectFooterSelector = '[data-connect-footer]'
        const connectFooter = body.locator(connectFooterSelector)
        await body.locator('[data-connection-input="1"]').waitFor()
        await connectFooter.waitFor()
        await connectFooter.getByRole('button', { name: '保存して閉じる', exact: true }).waitFor()
        await connectFooter.getByRole('button', { name: '接続を確かめる', exact: true }).waitFor()

        await page.addScriptTag({ content: measureFooterAtBottom.toString() })

        // LINE接続の入力面：入力列末尾の操作帯が画面下に浮かず、本文と重ならず main で末尾まで送れることを確かめる。
        await connectFooter.evaluate(element => {
          const marker = document.createElement('div')
          marker.dataset.clearanceProbe = ''
          marker.style.cssText = 'height:800px;flex:none'
          element.before(marker)
        })
        const measureConnect = () => page.evaluate(
          ([fSel]) => measureFooterAtBottom(fSel, null),
          [connectFooterSelector],
        )
        assertWizardFooterAtBottom(await measureConnect(), `${width}-connect`)

        const connectFault = await page.addStyleTag({ content: `${connectFooterSelector} { position: sticky !important; bottom: 0 !important; }` })
        const connectBroken = await measureConnect()
        assert.throws(() => assertWizardFooterAtBottom(connectBroken, `${width}-connect-fault`), /wizard footer must be static/)
        await connectFault.evaluate(element => element.remove())
        assertWizardFooterAtBottom(await measureConnect(), `${width}-connect-restored`)
        assert.ok(await connectFooter.isVisible())
        await page.evaluate(() => {
          document.querySelector('[data-clearance-probe]')?.remove()
          const main = document.querySelector('main#main-content')
          if (main) main.scrollTop = 0
        })

        // 4つの入力を進めて接続確認の面へ移り、共通の PageFooter と StickyBar も画面下に浮かず末尾まで送れることを確かめる。
        await page.locator('#v8-channel-id').fill('2001234567')
        await page.locator('#v8-channel-secret').fill('a'.repeat(32))
        await page.getByRole('button', { name: '次のステップ', exact: true }).click()

        await page.locator('#v8-provider-id').fill('2005648758')
        await page.getByRole('button', { name: '次のステップ', exact: true }).click()

        for (const box of await body.getByRole('checkbox').all()) await box.check()
        await page.getByRole('button', { name: '次のステップ', exact: true }).click()

        await page.locator('#v8-login-channel-id').fill('2007654321')
        await page.locator('#v8-login-channel-secret').fill('b'.repeat(32))
        for (const box of await body.getByRole('checkbox').all()) await box.check()
        await connectFooter.getByRole('button', { name: '接続を確かめる', exact: true }).click()

        const wizardFooterSelector = '[data-page-template="wizard"] > [data-template-region="footer"]'
        const footer = page.locator(wizardFooterSelector)
        await footer.locator('[data-shared-part="sticky-bar"]').waitFor()

        await body.evaluate(element => {
          const marker = document.createElement('div')
          marker.dataset.clearanceProbe = ''
          marker.style.cssText = 'height:800px;flex:none'
          element.append(marker)
        })
        const measureWizard = () => page.evaluate(
          ([fSel, bSel]) => measureFooterAtBottom(fSel, bSel),
          [wizardFooterSelector, '[data-shared-part="sticky-bar"]'],
        )
        assertWizardFooterAtBottom(await measureWizard(), `${width}-check`)

        const fault = await page.addStyleTag({ content: `${wizardFooterSelector} { position: sticky !important; bottom: 0 !important; }` })
        const broken = await measureWizard()
        assert.throws(() => assertWizardFooterAtBottom(broken, `${width}-check-fault`), /wizard footer must be static/)
        await fault.evaluate(element => element.remove())
        const restored = await measureWizard()
        assertWizardFooterAtBottom(restored, `${width}-check-restored`)
        assert.ok(await footer.isVisible())
      } finally { await page.close() }
    }
  } finally { await browser.close() }
})
