import { chromium } from '@playwright/test'
import { seedAdminStorage } from './seed-admin-storage.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { trackPendingApiRequests, waitForNavigationContent } from './navigation-content-ready.mjs'

const frame = (path = '/') => ({ url: () => `http://localhost${path}` })
const request = (path, { navigation = false, owner } = {}) => ({ url: () => `http://localhost${path}`, isNavigationRequest: () => navigation, frame: () => owner })
const respond = (page, req, status = 200, headers = {}) => page.emit('response', { request: () => req, status: () => status, headers: () => headers })
const setup = () => {
  const page = new EventEmitter(), main = frame('/next#section')
  page.mainFrame = () => main
  page.evaluate = async () => ({ text: true, busy: false })
  page.waitForTimeout = ms => new Promise(resolve => setTimeout(resolve, ms))
  return { page, main, pending: trackPendingApiRequests(page) }
}

test('committed navigation drops old requests including requests started during navigation, but waits for new requests', async () => {
  const { page, main, pending } = setup()
  const old = request('/api/old'), late = request('/api/late'), current = request('/api/current')
  page.emit('request', old)
  const nav = request('/next', { navigation: true, owner: main })
  page.emit('request', nav)
  page.emit('request', late)
  respond(page, nav)
  assert.equal(pending.size, 2)
  page.emit('framenavigated', main)
  assert.equal(pending.size, 0)
  page.emit('request', current)
  await assert.rejects(waitForNavigationContent(page, pending, 300), /pendingApi=1/)
  page.emit('requestfinished', current)
  await waitForNavigationContent(page, pending, 1000)
})

test('child frame and SPA navigations do not discard pending requests', () => {
  const { page, main, pending } = setup(), child = frame('/child')
  const api = request('/api/current')
  page.emit('request', api)
  page.emit('request', request('/child', { navigation: true, owner: child }))
  page.emit('framenavigated', child)
  page.emit('framenavigated', main)
  assert.ok(pending.has(api))
})

test('SPA URL change during a pending document navigation preserves requests', () => {
  const { page, main, pending } = setup(), api = request('/api/current')
  page.emit('request', api)
  page.emit('request', request('/different', { navigation: true, owner: main }))
  page.emit('framenavigated', main)
  assert.ok(pending.has(api))
})

test('uncommitted downloads, 204 and failed navigations preserve pending requests', () => {
  for (const event of ['requestfinished', 'requestfailed']) {
    const { page, main, pending } = setup(), api = request('/api/current')
    const nav = request('/next', { navigation: true, owner: main })
    page.emit('request', api)
    page.emit('request', nav)
    respond(page, nav)
    page.emit(event, nav)
    page.emit('framenavigated', main)
    assert.ok(pending.has(api), event)
  }
})

test('a response after a finished or failed navigation does not clear requests', () => {
  for (const event of ['requestfinished', 'requestfailed']) {
    const { page, main, pending } = setup(), api = request('/api/current')
    const nav = request('/next', { navigation: true, owner: main })
    page.emit('request', api)
    page.emit('request', nav)
    page.emit(event, nav)
    respond(page, nav)
    page.emit('framenavigated', main)
    assert.ok(pending.has(api), event)
  }
})

test('a non-navigation response at the SPA destination does not clear requests', () => {
  const { page, main, pending } = setup(), api = request('/api/current')
  const ordinary = request('/next', { owner: main })
  page.emit('request', api)
  page.emit('request', ordinary)
  respond(page, ordinary)
  page.emit('framenavigated', main)
  assert.ok(pending.has(api))
})

test('same URL SPA navigation before document response keeps pending API requests', () => {
  const { page, main, pending } = setup(), api = request('/api/current')
  const nav = request('/next', { navigation: true, owner: main })
  page.emit('request', api)
  page.emit('request', nav)
  page.emit('framenavigated', main)
  assert.ok(pending.has(api))
})

test('non-document responses cannot clear pending requests', () => {
  for (const [status, headers] of [[204, {}], [205, {}], [302, {}], [200, { 'content-disposition': 'attachment; filename=x' }]]) {
    const { page, main, pending } = setup(), api = request('/api/current')
    const nav = request('/next', { navigation: true, owner: main })
    page.emit('request', api)
    page.emit('request', nav)
    respond(page, nav, status, headers)
    page.emit('framenavigated', main)
    assert.ok(pending.has(api), `status ${status}`)
  }
})

test('child navigation cannot replace a pending main navigation', () => {
  const { page, main, pending } = setup(), child = frame('/next'), api = request('/api/current')
  const nav = request('/next', { navigation: true, owner: main })
  const childNav = request('/next', { navigation: true, owner: child })
  page.emit('request', nav)
  page.emit('request', childNav)
  respond(page, childNav)
  page.emit('request', api)
  page.emit('framenavigated', main)
  assert.ok(pending.has(api))
  respond(page, nav)
  page.emit('framenavigated', main)
  assert.equal(pending.size, 0)
})

test('child frame commit cannot clear main document requests', () => {
  const { page, main, pending } = setup(), child = frame('/next'), api = request('/api/current')
  const nav = request('/next', { navigation: true, owner: main })
  page.emit('request', nav)
  respond(page, nav)
  page.emit('request', api)
  page.emit('framenavigated', child)
  assert.ok(pending.has(api))
})

test('subsequent SPA navigation preserves new requests, even at the same API URL', () => {
  const { page, main, pending } = setup()
  const old = request('/api/same'), current = request('/api/same')
  const nav = request('/next', { navigation: true, owner: main })
  page.emit('request', old)
  page.emit('request', nav)
  respond(page, nav)
  page.emit('framenavigated', main)
  page.emit('request', current)
  page.emit('requestfinished', old)
  page.emit('framenavigated', main)
  assert.ok(pending.has(current))
})

test('overlapping navigations keep the response belonging to the committed document', () => {
  const { page, main, pending } = setup(), api = request('/api/current')
  const first = request('/next', { navigation: true, owner: main })
  const second = request('/other', { navigation: true, owner: main })
  page.emit('request', api)
  page.emit('request', first)
  page.emit('request', second)
  respond(page, first)
  page.emit('framenavigated', main)
  assert.equal(pending.size, 0)
})

test('a later overlapping navigation survives the first commit', () => {
  const { page, main, pending } = setup()
  const first = request('/next', { navigation: true, owner: main })
  const second = request('/next', { navigation: true, owner: main })
  page.emit('request', first)
  respond(page, first)
  page.emit('request', second)
  page.emit('framenavigated', main)
  const api = request('/api/first-document')
  page.emit('request', api)
  respond(page, second)
  page.emit('framenavigated', main)
  assert.equal(pending.size, 0)
})

test('a 304 document response permits navigation to clear old requests', () => {
  const { page, main, pending } = setup()
  const nav = request('/next', { navigation: true, owner: main })
  page.emit('request', request('/api/old'))
  page.emit('request', nav)
  respond(page, nav, 304)
  page.emit('framenavigated', main)
  assert.equal(pending.size, 0)
})

test('failed requests are removed', async () => {
  const { page, pending } = setup(), failed = request('/api/failure')
  page.emit('request', failed)
  page.emit('requestfailed', failed)
  await waitForNavigationContent(page, pending, 1000)
})

test('Chromium keeps new document requests after a navigation commits', async () => {
  const { chromium } = await import('@playwright/test')
  const browser = await chromium.launch()
  const page = await browser.newPage()
  let releaseNavigation, releaseApi
  const navigationGate = new Promise(resolve => { releaseNavigation = resolve })
  const apiGate = new Promise(resolve => { releaseApi = resolve })
  try {
    await page.route('http://guard.test/**', async route => {
      const path = new URL(route.request().url()).pathname
      if (path === '/next') await navigationGate
      if (path.startsWith('/api/')) await apiGate
      await route.fulfill({ contentType: 'text/html', body: path === '/next' ? '<main>next</main><script>fetch("/api/new")</script>' : '<main>old</main>' }).catch(() => {})
    })
    await page.goto('http://guard.test/old')
    const pending = trackPendingApiRequests(page)
    const oldStarted = page.waitForRequest(request => request.url() === 'http://guard.test/api/old')
    await page.evaluate(() => { setTimeout(() => fetch('/api/old').catch(() => {}), 200) })
    const navigationStarted = page.waitForRequest(request => request.url() === 'http://guard.test/next')
    const navigating = page.goto('http://guard.test/next', { waitUntil: 'domcontentloaded' })
    await navigationStarted
    await oldStarted
    assert.equal(pending.size, 1)
    const newStarted = page.waitForRequest(request => request.url() === 'http://guard.test/api/new')
    releaseNavigation()
    await navigating
    await newStarted
    assert.deepEqual([...pending].map(request => new URL(request.url()).pathname), ['/api/new'])
    await assert.rejects(waitForNavigationContent(page, pending, 300), /pendingApi=1/)
    releaseApi()
    await waitForNavigationContent(page, pending, 3000)
  } finally {
    releaseNavigation?.()
    releaseApi?.()
    await browser.close()
  }
})

test('管理画面の認証準備は隔離された予約見本へ入らず、見本の例外は検出する', async () => {
  const browser = await chromium.launch()
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    await page.route('http://admin.test/**', route => route.fulfill({
      contentType: 'text/html',
      body: new URL(route.request().url()).pathname === '/' ? '<iframe title="予約見本" sandbox="allow-scripts" src="/preview"></iframe>' : '<p>操作できる予約見本</p>',
    }))
    await page.addInitScript(seedAdminStorage, { lh_csrf: 'sample-admin-only' })
    await page.goto('http://admin.test/')
    const frame = page.frameLocator('iframe').first()
    await frame.locator('body').waitFor()
    assert.equal(await page.evaluate(() => localStorage.getItem('lh_csrf')), 'sample-admin-only')
    assert.deepEqual(errors, [])
    const denied = await frame.locator('body').evaluate(() => {
      const result = {}
      for (const [key, read] of Object.entries({ parent: () => parent.document, storage: () => localStorage })) {
        try { read(); result[key] = false } catch (error) { result[key] = error.name === 'SecurityError' }
      }
      return result
    })
    assert.deepEqual(denied, { parent: true, storage: true })
    const emitted = page.waitForEvent('pageerror')
    await frame.locator('body').evaluate(() => setTimeout(() => { throw new Error('sample-preview-error') }, 0))
    assert.equal((await emitted).message, 'sample-preview-error')
    assert.deepEqual(errors, ['sample-preview-error'])
  } finally { await page.close(); await browser.close() }
})
