import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PARITY_INIT } from './v8-parity.mjs'
import { connectGuardBrowser } from '../../apps/web/scripts/v8-guard/browser-session.mjs'
import { stubApi } from '../../apps/web/scripts/v8-guard/speed-budget.mjs'
import { mockFetch } from '../../apps/web/scripts/v8-guard/mock-local.mjs'

const mime = {
  '.html': 'text/html',
  '.js': 'application/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
}

async function openScenarioPage(browser, baseUrl, route, width) {
  const page = await browser.newPage({ viewport: { width, height: 900 } })
  try {
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    await stubApi(page, async (method, path) => {
      const response = await mockFetch(method, path)
      if (method === 'GET' && new URL(path, 'http://localhost').pathname === '/api/dashboard/style') {
        const body = JSON.parse(response.body)
        body.data = { ...body.data, style: 'standard', styleSelected: true, styleMode: 'configured' }
        return { ...response, body: JSON.stringify(body) }
      }
      return response
    })
    await page.addInitScript((init) => {
      for (const [key, value] of Object.entries(init)) localStorage.setItem(key, value)
    }, PARITY_INIT)
    const response = await page.goto(baseUrl + route)
    assert.ok(response?.ok(), `${route}: 応答失敗`)
    await page.waitForLoadState('networkidle')
    return { page, errors }
  } catch (error) {
    await page.close().catch(() => {})
    throw error
  }
}

async function measureFirstStep(page) {
  return page.evaluate(() => {
    const frame = document.querySelector('main [data-page-template="create"]')
    const split = frame?.querySelector('[data-template-region="body"]')
    const content = frame?.querySelector('[data-template-region="content"]')
    const preview = frame?.querySelector('[data-template-region="preview"]')
    const asideToggle = frame?.querySelector('[class*="asideToggle"]')
    const kindGroup = frame?.querySelector('[role="radiogroup"][aria-label="送るものの種類"]')
    const kindBreak = kindGroup?.querySelector('span[aria-hidden="true"]')
    const chips = [...(kindGroup?.querySelectorAll('button[role="radio"]') ?? [])]
    if (!frame || !split || !content || !preview || !asideToggle || !kindGroup || !kindBreak || chips.length < 6) return null
    const frameStyle = getComputedStyle(frame)
    const splitStyle = getComputedStyle(split)
    const previewStyle = getComputedStyle(preview)
    const toggleStyle = getComputedStyle(asideToggle)
    const breakStyle = getComputedStyle(kindBreak)
    const firstChip = chips[0].getBoundingClientRect()
    const sixthChip = chips[5].getBoundingClientRect()
    const contentRect = content.getBoundingClientRect()
    const previewRect = preview.getBoundingClientRect()
    return {
      boardId: frame.getAttribute('data-design-node'),
      containerName: frameStyle.containerName,
      containerType: frameStyle.containerType,
      frameWidth: Math.round(frame.getBoundingClientRect().width),
      previewNarrow: preview.getAttribute('data-preview-narrow'),
      previewDisplay: previewStyle.display,
      previewWidth: Math.round(previewRect.width),
      previewBesideContent: previewRect.width > 0 && previewRect.left >= contentRect.right - 2,
      asideToggleDisplay: toggleStyle.display,
      splitDisplay: splitStyle.display,
      splitDirection: splitStyle.flexDirection,
      kindBreakDisplay: breakStyle.display,
      sixthChipWrapped: sixthChip.top >= firstChip.bottom - 1,
    }
  })
}

export async function verifyScenarioNarrowContainer(browser, baseUrl) {
  const { page, errors } = await openScenarioPage(browser, baseUrl, '/scenarios/first-step?id=scenario-0', 1440)
  try {
    await page.waitForFunction(() => Boolean(document.querySelector('main [data-page-template="create"] [role="radiogroup"][aria-label="送るものの種類"]')))
    const wide = await measureFirstStep(page)
    assert.ok(wide, 'シナリオ作成2の実要素が揃っている')
    assert.equal(wide.boardId, 'V6xAo')
    assert.ok(wide.containerName.split(/\s+/).includes('v8-page'), `親フレームのcontainer-nameにv8-pageがある (${wide.containerName})`)
    assert.equal(wide.containerType, 'inline-size')
    assert.ok(wide.frameWidth >= 1100, `1440幅のコンテナ実幅は1100以上 (${wide.frameWidth})`)
    assert.equal(wide.previewNarrow, 'hidden')
    assert.notEqual(wide.previewDisplay, 'none')
    assert.ok(wide.previewBesideContent, '広い幅では右欄が入力欄の右隣に並ぶ')
    assert.equal(wide.asideToggleDisplay, 'none')
    assert.equal(wide.kindBreakDisplay, 'none')

    const chromeWidth = 1440 - wide.frameWidth
    await page.setViewportSize({ width: 1100 + chromeWidth, height: 900 })
    await page.waitForFunction(() => Math.round(document.querySelector('main [data-page-template="create"]').getBoundingClientRect().width) === 1100)
    const at1100 = await measureFirstStep(page)
    assert.equal(at1100.frameWidth, 1100)
    assert.notEqual(at1100.previewDisplay, 'none', 'コンテナ幅1100pxでは右欄を消さない')
    assert.equal(at1100.asideToggleDisplay, 'none')
    assert.equal(at1100.kindBreakDisplay, 'none', 'コンテナ幅1100pxでは種類折り返しを入れない')

    await page.setViewportSize({ width: 1099 + chromeWidth, height: 900 })
    await page.waitForFunction(() => Math.round(document.querySelector('main [data-page-template="create"]').getBoundingClientRect().width) === 1099)
    const at1099 = await measureFirstStep(page)
    assert.equal(at1099.frameWidth, 1099)
    assert.equal(at1099.previewDisplay, 'none', 'コンテナ幅1099pxで右欄を非表示にする')
    assert.equal(at1099.previewWidth, 0)
    assert.equal(at1099.asideToggleDisplay, 'block', 'コンテナ幅1099pxで右欄を開く入口を出す')
    assert.equal(at1099.kindBreakDisplay, 'block', 'コンテナ幅1099pxで画面CSSの種類折り返しが効く')
    assert.equal(at1099.sixthChipWrapped, true, 'コンテナ幅1099pxで6個目の種類ボタンが2段目へ折り返される')

    await page.setViewportSize({ width: 1152, height: 900 })
    await page.waitForFunction(() => document.querySelector('main [data-page-template="create"]')?.getAttribute('data-design-node') === 'U5rxyH')
    const at1152 = await measureFirstStep(page)
    assert.equal(at1152.boardId, 'U5rxyH')
    assert.ok(at1152.frameWidth <= 1099)
    assert.equal(at1152.previewDisplay, 'none')
    assert.equal(at1152.kindBreakDisplay, 'block')
    assert.equal(at1152.sixthChipWrapped, true)

    await page.setViewportSize({ width: 1024, height: 900 })
    await page.waitForFunction(() => window.innerWidth === 1024)
    const split1024 = await page.evaluate(() => {
      const frame = document.querySelector('main [data-page-template="create"]')
      const split = frame.querySelector('[data-template-region="body"]')
      const content = frame.querySelector('[data-template-region="content"]')
      const preview = frame.querySelector('[data-template-region="preview"]')
      preview.removeAttribute('data-preview-narrow')
      const c = content.getBoundingClientRect()
      const p = preview.getBoundingClientRect()
      return {
        direction: getComputedStyle(split).flexDirection,
        sideBySide: p.width > 0 && p.left >= c.right - 2,
      }
    })
    assert.notEqual(split1024.direction, 'column', '1024pxではsplitを縦積みにしない')
    assert.equal(split1024.sideBySide, true, '1024pxでは残す右欄が本文の右隣に並ぶ')

    await page.setViewportSize({ width: 1023, height: 900 })
    await page.waitForFunction(() => window.innerWidth === 1023)
    const split1023 = await page.evaluate(() => {
      const frame = document.querySelector('main [data-page-template="create"]')
      const split = frame.querySelector('[data-template-region="body"]')
      const content = frame.querySelector('[data-template-region="content"]')
      const preview = frame.querySelector('[data-template-region="preview"]')
      const c = content.getBoundingClientRect()
      const p = preview.getBoundingClientRect()
      preview.setAttribute('data-preview-narrow', 'hidden')
      return {
        display: getComputedStyle(split).display,
        direction: getComputedStyle(split).flexDirection,
        stackedBelow: p.width > 0 && p.top >= c.bottom - 2,
      }
    })
    assert.equal(split1023.display, 'flex')
    assert.equal(split1023.direction, 'column', '1023px以下でsplitが縦積みになる')
    assert.equal(split1023.stackedBelow, true, '1023px以下では右欄が本文の下へ縦積みになる')
    assert.deepEqual(errors, [])
  } finally {
    await page.close()
  }

  const dashRun = await openScenarioPage(browser, baseUrl, '/', 1440)
  try {
    await dashRun.page.waitForFunction(() => Boolean(document.querySelector('main [data-template-region="row"] [data-template-region="aside"]')))
    const dashWide = await dashRun.page.evaluate(() => {
      const row = document.querySelector('main [data-template-region="row"]')
      const cell = row.firstElementChild.getBoundingClientRect()
      const aside = row.querySelector('[data-template-region="aside"]').getBoundingClientRect()
      return { sideBySide: aside.left >= cell.right - 2 }
    })
    assert.equal(dashWide.sideBySide, true, '1440pxではダッシュボード段の右欄が横並びになる')

    await dashRun.page.setViewportSize({ width: 1024, height: 900 })
    await dashRun.page.waitForFunction(() => window.innerWidth === 1024)
    const restaurant1024 = await dashRun.page.evaluate(() => {
      const row = document.querySelector('main [data-template-region="row"]')
      row.setAttribute('data-row', 'restaurant')
      row.removeAttribute('data-aside-size')
      return getComputedStyle(row).flexDirection
    })
    assert.notEqual(restaurant1024, 'column', '1024pxではrestaurant段も縦積みにしない')

    await dashRun.page.setViewportSize({ width: 1023, height: 900 })
    await dashRun.page.waitForFunction(() => window.innerWidth === 1023)
    const dash1023 = await dashRun.page.evaluate(() => {
      const row = document.querySelector('main [data-template-region="row"]')
      const cell = row.firstElementChild.getBoundingClientRect()
      const aside = row.querySelector('[data-template-region="aside"]').getBoundingClientRect()
      return {
        direction: getComputedStyle(row).flexDirection,
        stackedBelow: aside.top >= cell.bottom - 2,
      }
    })
    assert.equal(dash1023.direction, 'column', '1023px以下でdashboardRowが縦積みになる')
    assert.equal(dash1023.stackedBelow, true, '1023px以下でダッシュボード右欄が下へ回る')
    assert.deepEqual(dashRun.errors, [])
  } finally {
    await dashRun.page.close()
  }
}

export async function withBuiltAdminServer(outRoot, run, { connectBrowser = connectGuardBrowser } = {}) {
  assert.ok(existsSync(join(outRoot, 'version.json')), '本物の静的出力を先に組み立てる')
  const server = createServer((req, res) => {
    const path = resolve(outRoot, `.${new URL(req.url, 'http://localhost').pathname}`)
    const file = [path, `${path}.html`, join(path, 'index.html')].find((candidate) => candidate.startsWith(`${outRoot}/`) && existsSync(candidate) && statSync(candidate).isFile())
    if (!file) { res.writeHead(404); res.end(); return }
    res.writeHead(200, { 'content-type': mime[extname(file)] ?? 'application/octet-stream' })
    res.end(readFileSync(file))
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject)
      resolve()
    })
  })
  let browser
  let primaryError
  try {
    const baseUrl = `http://127.0.0.1:${server.address().port}`
    browser = await connectBrowser()
    await run(browser, baseUrl)
  } catch (error) {
    primaryError = error
    throw error
  } finally {
    try {
      await browser?.close()
    } catch (closeError) {
      if (!primaryError) throw closeError
    } finally {
      server.closeAllConnections?.()
      await new Promise((resolve) => server.close(() => resolve()))
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const outRoot = resolve(fileURLToPath(new URL('../../apps/web/out/', import.meta.url)))
  try {
    await withBuiltAdminServer(outRoot, verifyScenarioNarrowContainer)
    console.log('scenario-narrow-container: 合格')
  } catch (error) {
    console.error(error)
    process.exitCode = 1
  }
}
