import test from 'node:test'
import assert from 'node:assert/strict'
import { connectGuardBrowser } from './browser-session.mjs'
import { openPage } from './browser-env.mjs'

test('LINE接続の本文末尾は下の操作帯の高さだけ上に送れる', async () => {
  const browser = await connectGuardBrowser()
  try {
    for (const width of [1152, 1440]) {
      const page = await openPage(browser, { baseUrl: process.env.V8_GUARD_BASE, route: '/accounts/new', width, height: 900, stable: true })
      try {
        await page.getByRole('group', { name: 'お店のLINE公式アカウントはありますか？' }).getByRole('radio', { name: 'はい' }).check()
        await page.getByRole('group', { name: 'いまの友だちを、musuboでもそのまま使いますか？' }).getByRole('radio', { name: 'いいえ' }).check()
        await page.getByRole('group', { name: 'LINEの配信ツールを、ほかに使っていますか？' }).getByRole('radio', { name: 'いいえ' }).check()
        await page.getByRole('button', { name: 'LINE接続へ進む', exact: true }).click()
        const body = page.locator('[data-page-template="wizard"] > [data-template-region="body"]')
        const footer = page.locator('[data-page-template="wizard"] > [data-template-region="footer"]')
        await body.locator('[data-connection-input="1"]').waitFor()
        // 内容が長くなる場合も実際に末尾まで送れることを確かめる。
        await body.evaluate(element => { const marker = document.createElement('div'); marker.dataset.clearanceProbe = ''; marker.style.cssText = 'height:800px;flex:none'; element.append(marker) })
        const measure = async () => {
          await body.evaluate(element => { element.scrollTop = element.scrollHeight })
          return page.evaluate(() => {
            const body = document.querySelector('[data-page-template="wizard"] > [data-template-region="body"]')
            const footer = document.querySelector('[data-page-template="wizard"] > [data-template-region="footer"]')
            const marker = body.querySelector('[data-clearance-probe]')
            return { clearance: body.getBoundingClientRect().bottom - marker.getBoundingClientRect().bottom, footerHeight: footer.getBoundingClientRect().height }
          })
        }
        const good = result => result.clearance >= result.footerHeight
        assert.ok(good(await measure()), `${width}: 下の帯の高さ分の余白が必要`)
        // 元の余白を外すと同じ測定が異常を検出し、戻すと回復する。
        const fault = await page.addStyleTag({ content: '[data-page-template="wizard"][data-has-footer] > [data-template-region="body"]::after { display:none !important }' })
        assert.equal(good(await measure()), false, `${width}: 余白を外した故障を検出`)
        await fault.evaluate(element => element.remove())
        assert.ok(good(await measure()), `${width}: 余白の復元`)
        assert.ok(await footer.isVisible())
      } finally { await page.close() }
    }
  } finally { await browser.close() }
})
