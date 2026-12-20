import test from 'node:test'
import assert from 'node:assert/strict'
import { connectGuardBrowser } from './browser-session.mjs'
import { trackPendingApiRequests } from './navigation-content-ready.mjs'
import { waitForPresentationReady } from './presentation-ready.mjs'

test('inventory waits for final content and API completion; broken and slow pages fail', async () => {
  const browser = await connectGuardBrowser()
  const page = await browser.newPage()
  const pending = trackPendingApiRequests(page)
  try {
    await page.route('http://presentation.test/**', route => route.fulfill({ contentType: 'text/html', body: '<main><h1>一覧</h1></main>' }))
    await page.goto('http://presentation.test/')
    for (const kind of ['unspecified', 'not-found']) {
      await page.setContent(`<main><div data-target-missing="${kind}"><p>対象の案内</p></div></main>`)
      await waitForPresentationReady(page, pending)
    }
    // 仮見出しがあるだけでは通さない。本文が到着して初めて通る。
    await page.setContent('<main><h1>一覧</h1><div aria-busy="true">読み込み中</div></main>')
    await assert.rejects(waitForPresentationReady(page, pending, 350), /busy=true/)
    await page.evaluate(() => setTimeout(() => document.querySelector('[aria-busy]').remove(), 150))
    await waitForPresentationReady(page, pending)
    // 見出しの後に始まるAPIも監視する。
    let release
    const gate = new Promise(resolve => { release = resolve })
    await page.route('**/api/slow', async route => { await gate; await route.fulfill({ json: {} }).catch(() => {}) })
    const started = page.waitForRequest('**/api/slow')
    await page.evaluate(() => { void fetch('http://presentation.test/api/slow') })
    await started
    await assert.rejects(waitForPresentationReady(page, pending, 350), /pendingApi=1.*\/api\/slow/)
    release()
    await waitForPresentationReady(page, pending)
    for (const body of ['<h1>一覧</h1><div data-list-state="error">失敗</div>', '<div data-target-missing="error">失敗</div>', '画面を表示できませんでした']) {
      await page.setContent(`<main>${body}</main>`)
      await assert.rejects(waitForPresentationReady(page, pending), /取得失敗|画面のエラー境界/)
    }
    await page.setContent('<main><p>壊れた本文</p></main>')
    await assert.rejects(waitForPresentationReady(page, pending, 350), /content=false/)
    await page.setContent('<main><h1>一覧</h1><div aria-busy="true">終わらない取得</div></main>')
    const slowStart = performance.now()
    await assert.rejects(waitForPresentationReady(page, pending), /busy=true/)
    assert.ok(performance.now() - slowStart >= 5000)
    await page.setContent('<main><h1>一覧</h1><div hidden aria-busy="true">非表示</div></main>')
    await waitForPresentationReady(page, pending)
  } finally { await browser.close() }
})


test('inventory waits for a font requested after heading render and for main images', async () => {
  const browser = await connectGuardBrowser()
  const page = await browser.newPage()
  let releaseFont, releaseImage
  const fontGate = new Promise(resolve => { releaseFont = resolve })
  const imageGate = new Promise(resolve => { releaseImage = resolve })
  try {
    await page.route('http://media.test/font.woff2', async route => { await fontGate; await route.fulfill({ status: 404, body: '' }).catch(() => {}) })
    await page.route('http://media.test/image.svg', async route => { await imageGate; await route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>' }).catch(() => {}) })
    const fontStarted = page.waitForRequest('http://media.test/font.woff2')
    await page.setContent('<style>@font-face{font-family:delayed;src:url(http://media.test/font.woff2)}h1{font-family:delayed}</style><main><h1>一覧</h1></main>', { waitUntil: 'domcontentloaded' })
    await fontStarted
    await assert.rejects(waitForPresentationReady(page, new Set(), 350), /fontsReady=false/)
    releaseFont()
    await waitForPresentationReady(page, new Set())
    const imageStarted = page.waitForRequest('http://media.test/image.svg')
    await page.evaluate(() => document.querySelector('main').insertAdjacentHTML('beforeend', '<img src="http://media.test/image.svg" alt="見本">'))
    await imageStarted
    await assert.rejects(waitForPresentationReady(page, new Set(), 350), /imagesReady=false/)
    releaseImage()
    await waitForPresentationReady(page, new Set())
  } finally { releaseFont(); releaseImage(); await browser.close() }
})


test('offscreen lazy images do not block inventory, but visible lazy images must finish', async () => {
  const browser = await connectGuardBrowser()
  const page = await browser.newPage()
  let release
  const gate = new Promise(resolve => { release = resolve })
  try {
    await page.route('http://lazy.test/image.svg', async route => { await gate; await route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>' }).catch(() => {}) })
    await page.setContent('<main><h1>一覧</h1><img loading="lazy" width="10" height="10" style="position:absolute;top:10000px" src="http://lazy.test/image.svg" alt="見本"></main>', { waitUntil: 'domcontentloaded' })
    await waitForPresentationReady(page, new Set())
    assert.equal(await page.locator('img').evaluate(image => image.complete), false)
    const requested = page.waitForRequest('http://lazy.test/image.svg')
    await page.locator('img').evaluate(image => { image.style.top = '0px' })
    await requested
    await assert.rejects(waitForPresentationReady(page, new Set(), 350), /imagesReady=false/)
    release()
    await waitForPresentationReady(page, new Set())
  } finally { release(); await browser.close() }
})
