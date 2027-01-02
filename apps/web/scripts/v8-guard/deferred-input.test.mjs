import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { connectGuardBrowser } from './browser-session.mjs'
import { stubApi } from './speed-budget.mjs'
import { mockFetch } from './mock-local.mjs'
import { PARITY_INIT } from '../../../../scripts/visual-qa/v8-parity.mjs'

const root = resolve(process.env.V8_GUARD_DETAIL_OUT ?? fileURLToPath(new URL('../../out/', import.meta.url)))
const budgets = JSON.parse(readFileSync(new URL('./deferred-input-budget.json', import.meta.url), 'utf8'))
const cases = [
  { path: '/tags/new', label: 'タグ名' },
  { path: '/scenarios/new', label: 'シナリオ名' },
  { path: '/common-actions/new', label: '共通アクション名' },
]
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json' }

/** Native idle deadlines remain native; hold only the opportunity to start background work. */
function holdIdle() {
  const request = window.requestIdleCallback.bind(window), cancel = window.cancelIdleCallback.bind(window)
  const queued = new Map(), handles = new Map()
  let released = false, serial = 0
  window.requestIdleCallback = (callback, options) => {
    const id = ++serial
    if (released) handles.set(id, request(callback, options))
    else queued.set(id, { callback, options })
    return id
  }
  window.cancelIdleCallback = id => { queued.delete(id); if (handles.has(id)) cancel(handles.get(id)) }
  window.releaseBackground = () => {
    released = true
    for (const [id, { callback, options }] of queued) handles.set(id, request(callback, options))
    queued.clear()
  }
}

async function fixture(method, path) {
  const response = await mockFetch(method, path)
  if (!['/api/staff/me', '/api/auth/session'].includes(path.split('?')[0])) return response
  const body = JSON.parse(response.body)
  body.data = { ...body.data, role: 'owner', readOnly: false, accountScope: 'all', impersonation: null }
  return { ...response, body: JSON.stringify(body) }
}

async function serveBuild() {
  const server = createServer((req, res) => {
    const path = resolve(root, `.${new URL(req.url, 'http://localhost').pathname}`)
    const file = [path, `${path}.html`, join(path, 'index.html')].find(file => file.startsWith(root + '/') && existsSync(file) && statSync(file).isFile())
    if (!file) { res.writeHead(404); res.end(); return }
    res.writeHead(200, { 'content-type': mime[extname(file)] ?? 'application/octet-stream' })
    res.end(readFileSync(file))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return { server, base: `http://127.0.0.1:${server.address().port}` }
}

for (const entry of cases) for (const mode of ['keys', 'composition', ...(entry.path === '/tags/new' ? ['failure'] : [])]) {
  test(`追加CSS待ちでも入力を失わない ${entry.path} ${mode}`, async () => {
    const { server, base } = await serveBuild()
    const browser = await connectGuardBrowser()
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })
    let started, completed
    const cssStarted = new Promise(resolve => { started = resolve })
    const cssCompleted = new Promise(resolve => { completed = resolve })
    let backgroundRequested = false
    const errors = []
    try {
      page.on('pageerror', error => errors.push(error.message))
      await page.addInitScript(holdIdle)
      await page.addInitScript(init => { for (const [key, value] of Object.entries(init)) localStorage.setItem(key, value) }, PARITY_INIT)
      await stubApi(page, fixture)
      await page.route('**/*.css', async route => {
        const response = await route.fetch()
        const body = await response.body()
        if (!body.toString().includes('.musubot_host__')) { await route.fulfill({ response, body }); return }
        backgroundRequested = true
        started()
        if (mode === 'failure') { try { await route.abort() } finally { completed() }; return }
        await new Promise(resolve => setTimeout(resolve, 2500))
        try { await route.fulfill({ response, body }) } finally { completed() }
      })
      assert.ok((await page.goto(base + entry.path))?.ok())
      const input = page.getByRole('textbox', { name: entry.label, exact: true })
      await input.click()
      assert.equal(backgroundRequested, false, '初期表示へ案内役のCSSを混ぜない')
      await page.evaluate(() => window.releaseBackground())
      await Promise.race([cssStarted, new Promise((_, reject) => setTimeout(() => reject(new Error('追加CSSの要求がない')), 5000))])
      if (mode === 'keys' || mode === 'failure') {
        const value = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcd'
        await page.keyboard.type(value, { delay: 75 })
        assert.equal(await input.inputValue(), value, '人の速度で打った先頭も残る')
      } else {
        const cdp = await page.context().newCDPSession(page)
        const reading = 'もどるまえのにゅうりょく'
        for (let n = 1; n <= reading.length; n++) {
          const text = reading.slice(0, n)
          await cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
          assert.equal(await input.inputValue(), text, '変換している途中も消えない')
          await page.waitForTimeout(75)
        }
        await cdp.send('Input.insertText', { text: '戻る前の入力' })
        assert.equal(await input.inputValue(), '戻る前の入力', '確定した全文も残る')
      }
      await cssCompleted
      if (mode === 'failure') assert.equal(await page.locator('[data-musubot]').count(), 0, '読めない案内役だけ出さない')
      else await page.locator('[data-musubot]').waitFor({ state: 'attached' })
      assert.deepEqual(errors, [], '読み込み失敗も未処理エラーにしない')
      assert.equal(await input.evaluate(el => document.activeElement === el), true, '焦点を奪わない')
    } finally {
      if (backgroundRequested) await cssCompleted
      await page.close()
      await browser.close()
      await new Promise(resolve => server.close(resolve))
    }
  })
}

test('最初に配るJSは修正前の上限を超えない', async () => {
  const { server, base } = await serveBuild()
  try {
    for (const { path } of cases) {
      const response = await fetch(base + path)
      assert.ok(response.ok, path)
      const html = await response.text()
      const files = [...new Set([...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)].map(match => new URL(match[1], base).href))]
      assert.ok(files.length > 0, path)
      const bytes = await Promise.all(files.map(async file => {
        const response = await fetch(file)
        assert.ok(response.ok, file)
        return Buffer.from(await response.arrayBuffer())
      }))
      const raw = bytes.reduce((sum, file) => sum + file.byteLength, 0)
      const gzip = bytes.reduce((sum, file) => sum + gzipSync(file, { level: 9 }).byteLength, 0)
      assert.ok(raw <= budgets[path].raw && gzip <= budgets[path].gzip, `${path}: raw=${raw}, gzip=${gzip}, 上限=${JSON.stringify(budgets[path])}`)
      console.log(`initial JS ${path}: raw=${raw}, gzip=${gzip}`)
    }
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
})

test('見つからないページの本体は要る時だけ読み、失敗しても外枠を残してやり直せる', async () => {
  const { server, base } = await serveBuild()
  const browser = await connectGuardBrowser()
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  let broken = true, requested = 0, release
  const held = new Promise(resolve => { release = resolve })
  try {
    await page.addInitScript(init => { for (const [key, value] of Object.entries(init)) localStorage.setItem(key, value) }, PARITY_INIT)
    await stubApi(page, fixture)
    await page.route('**/*.js', async route => {
      const response = await route.fetch()
      const body = await response.body()
      if (!body.toString().includes('not-found-title')) { await route.fulfill({ response, body }); return }
      requested++
      if (!broken) { await route.fulfill({ response, body }); return }
      await held
      await route.abort()
    })
    assert.ok((await page.goto(base + '/tags/new'))?.ok())
    await page.getByRole('textbox', { name: 'タグ名', exact: true }).waitFor()
    assert.equal(requested, 0, 'ふつうの画面では見つからないページの本体を配らない')
    await page.goto(base + '/404')
    const menu = page.locator('a[href="/tags"]').first()
    await menu.waitFor({ state: 'attached' })
    await page.locator('main [data-list-state="loading"][aria-label="読み込んでいます"]').waitFor()
    release()
    const retry = page.getByRole('button', { name: 'もう一度読み込む', exact: true })
    await retry.waitFor()
    assert.equal(await page.getByText('ページが見つかりません', { exact: true }).last().isVisible(), true)
    assert.equal(await menu.count(), 1, '本体を読めなくてもメニューは残る')
    assert.equal(await page.getByText('画面を表示できませんでした', { exact: true }).count(), 0)
    broken = false
    await retry.click()
    await page.getByRole('button', { name: '前のページへ戻る', exact: true }).waitFor()
    assert.equal(await retry.count(), 0)
  } finally {
    release()
    await page.close()
    await browser.close()
    await new Promise(resolve => server.close(resolve))
  }
})

for (const mode of ['abort', 'hang']) test(`通常の部品はCSSの${mode}でも復帰し、画面全体を落とさない`, async () => {
  const { server, base } = await serveBuild()
  const browser = await connectGuardBrowser()
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  let armed = false, target, release
  const held = new Promise(resolve => { release = resolve })
  let notify
  const requested = new Promise(resolve => { notify = resolve })
  try {
    await page.addInitScript(holdIdle)
    await page.addInitScript(init => { for (const [key, value] of Object.entries(init)) localStorage.setItem(key, value) }, PARITY_INIT)
    await stubApi(page, fixture)
    await page.route('**/*.css', async route => {
      if (!armed) { await route.continue(); return }
      const url = route.request().url()
      if (target && target !== url) { await route.continue(); return }
      if (!target) {
        const response = await route.fetch()
        const body = await response.body()
        if (!body.toString().includes('dashboard-editor')) { await route.fulfill({ response, body }); return }
      }
      target = url
      notify()
      if (mode === 'abort') { await held; await route.abort().catch(() => {}); return }
      await held
      await route.abort().catch(() => {})
    })
    await page.goto(base + '/')
    const edit = page.getByRole('button', { name: '表示を変更する', exact: true })
    await edit.waitFor()
    await page.waitForTimeout(3000)
    armed = true
    await edit.click()
    await Promise.race([requested, new Promise((_, reject) => setTimeout(() => reject(new Error('編集窓のCSS要求がない')), 5000))])
    for (const tags of await page.locator('a[href="/tags"]').all()) {
      const section = tags.locator('xpath=ancestor::div[button[@aria-expanded]][1]/button')
      if (await section.isVisible() && await section.getAttribute('aria-expanded') === 'false') await section.click()
    }
    await page.locator('a[href="/tags"]:visible').first().click()
    await page.getByRole('link', { name: /タグを作る/ }).first().click()
    const input = page.getByRole('textbox', { name: 'タグ名', exact: true })
    await input.fill('書きかけ')
    const value = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123'
    const typing = page.keyboard.type(value, { delay: 75 })
    if (mode === 'abort') { await page.waitForTimeout(200); release() }
    await typing
    const expected = '書きかけ' + value
    if (mode === 'abort') assert.equal(await input.inputValue(), expected)
    if (mode === 'hang') {
      await page.waitForTimeout(12000)
      await page.keyboard.type(value, { delay: 75 })
      console.log(JSON.stringify({ cssTimeoutInput: { expected: expected + value, actual: await input.inputValue() } }))
      assert.equal(await input.inputValue(), expected + value, '時間切れ後も追加入力を保持する')
    }
    assert.equal(await page.getByText('画面を表示できませんでした', { exact: true }).count(), 0)
    // 保存しない確認を通って戻り、同じコードの永久待ちが残っていないことも確かめる。
    await page.locator('a[href="/"]:visible').first().click()
    const discard = page.getByRole('button', { name: '保存せずに移る', exact: true })
    await discard.waitFor({ state: 'visible', timeout: 3000 }).then(() => discard.click(), () => {})
    await page.getByRole('button', { name: '表示を変更する', exact: true }).click()
    await page.getByRole('dialog', { name: 'ダッシュボード編集', exact: true }).waitFor({ timeout: 15000 })
  } finally {
    release()
    await page.close()
    await browser.close()
    await new Promise(resolve => server.close(resolve))
  }
})
