import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { existsSync, statSync, readFileSync, mkdirSync } from 'node:fs'
import { resolve, join, extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { connectGuardBrowser } from './browser-session.mjs'
import { openPage } from './browser-env.mjs'
import { mockFetch } from './mock-local.mjs'
const root = fileURLToPath(new URL('../../out', import.meta.url))
const shots = process.env.CAROUSEL_QUESTION_SHOTS
const date = '2026-12-09T10:00:00Z'
const native = Array.from({ length: 12 }, (_, i) => ({
  id: `same-${i}`, name: `商品紹介${String(i + 1).padStart(2, '0')}`, accountId: 'visual-qa-account', category: '',
  messageType: 'carousel', messageContent: '[]', folderId: 'native-folder', question: null, questionStatus: 'published',
  usageCount: 0, tapCount: 0, monthlySendCount: 0, totalSendCount: 0, hasDraft: false, publishedVersion: 1, publishedAt: date,
  draftRevision: 0, createdAt: date, updatedAt: date,
}))
const assets = Array.from({ length: 12 }, (_, i) => ({
  id: `same-${i}`, name: `おすすめ${String(i + 1).padStart(2, '0')}`, kind: 'card_message', lineAccountId: 'visual-qa-account',
  folderId: 'asset-folder', payload: { description: '今週のおすすめ', cards: [{ title: 'おすすめ', description: 'ご案内', imageUrl: '', actionLabel: '詳しく見る', actionUrl: 'https://example.com' }] },
  status: 'draft', hasDraft: true, createdAt: date, updatedAt: date,
}))
async function fixture(method, path) {
  const url = new URL(path, 'http://fixture')
  const ok = data => ({ status: 200, body: JSON.stringify({ success: true, data }) })
  if (method === 'GET' && url.pathname === '/api/templates') return ok(native)
  if (method === 'GET' && url.pathname === '/api/broadcast-message-assets') return ok(assets)
  if (method === 'GET' && url.pathname === '/api/broadcast-message-assets/counts') return ok({ card_message: 12, rich_message: 0, research: 0 })
  if (method === 'GET' && url.pathname === '/api/broadcast-message-assets/folders') return ok([{ id: 'asset-folder', name: '商品' }])
  if (method === 'GET' && url.pathname === '/api/folders' && url.searchParams.get('kind') === 'template') return ok([{ id: 'native-folder', name: '商品', color: null, displayOrder: 0, accountId: 'visual-qa-account' }])
  return mockFetch(method, path)
}
let server, base
before(async () => {
  assert.ok(existsSync(join(root, 'templates.html')), 'web buildの実際の出力を使う')
  const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png' }
  server = createServer((req, res) => {
    const path = resolve(root, `.${new URL(req.url, 'http://localhost').pathname}`)
    const file = [path, `${path}.html`, join(path, 'index.html')].find(p => p.startsWith(`${root}/`) && existsSync(p) && statSync(p).isFile())
    if (!file) { res.writeHead(404); res.end(); return }
    res.writeHead(200, { 'content-type': mime[extname(file)] ?? 'application/octet-stream' }); res.end(readFileSync(file))
  })
  await new Promise(done => server.listen(0, '127.0.0.1', done)); base = `http://127.0.0.1:${server.address().port}`
  if (shots) mkdirSync(shots, { recursive: true })
})
after(() => server && new Promise(done => server.close(done)))
async function checkWidth(page) {
  assert.deepEqual(await page.evaluate(() => ({ pageX: document.documentElement.scrollWidth > innerWidth + 1,
    outside: [...document.querySelectorAll('main table,main input,main [data-template-region="stats"]')].some(el => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.left < -1 || r.right > innerWidth + 1) }) })), { pageX: false, outside: false })
}
for (const width of [1152, 1440]) {
  test(`カルーセルの両方の保存先を数え、絞り込みとページ送りを行う ${width}`, async () => {
    const browser = await connectGuardBrowser(); let page
    try {
      page = await openPage(browser, { baseUrl: base, route: '/templates?tab=card_message', width, stable: true, requireSuccess: true, apiFetch: fixture })
      await page.getByText('商品紹介01', { exact: true }).waitFor()
      assert.equal(await page.getByRole('tab', { name: 'カルーセル 24', exact: true }).count(), 1)
      assert.equal(await page.locator('tbody tr').count(), 20)
      await checkWidth(page)
      if (shots) await page.screenshot({ path: join(shots, `carousel-${width}.png`), fullPage: true })
      await page.getByPlaceholder('カルーセルを探す').fill('おすすめ01')
      await page.getByText('おすすめ01', { exact: true }).waitFor()
      await page.waitForFunction(() => document.querySelectorAll('tbody tr').length === 1)
      await page.getByPlaceholder('カルーセルを探す').fill('商品紹介12')
      await page.getByText('商品紹介12', { exact: true }).waitFor()
      assert.equal(await page.locator('tbody tr').count(), 1)
      await page.getByPlaceholder('カルーセルを探す').fill('')
      await page.waitForFunction(() => document.querySelectorAll('tbody tr').length === 20)
      const next = page.getByRole('button', { name: /次のページ/ })
      await next.click()
      await page.waitForFunction(() => document.querySelectorAll('tbody tr').length === 4)
      await page.getByRole('button', { name: /よく使う絞り込み/ }).click()
      await page.getByRole('menuitem', { name: '下書き', exact: true }).click()
      await page.waitForFunction(() => document.querySelectorAll('tbody tr').length === 12)
      assert.equal(await page.getByText('商品紹介01', { exact: true }).count(), 0)
      assert.equal(await page.getByText('おすすめ01', { exact: true }).count(), 1)
      await checkWidth(page)
    } finally { await page?.close(); await browser.close() }
  })
  test(`質問の選択肢へ複数の共通アクションを追加できる ${width}`, async () => {
    const browser = await connectGuardBrowser(); let page
    try {
      page = await openPage(browser, { baseUrl: base, route: '/templates/questions/new', width, height: 1200, stable: true, requireSuccess: true, apiFetch: fixture })
      await page.getByRole('button', { name: /選択肢 1 の押されたら/ }).click()
      await page.getByRole('button', { name: '選択後の挙動', exact: true }).click()
      await page.getByRole('button', { name: '動きを実行する', exact: true }).click()
      for (const text of ['受付が完了しました', '担当者からご案内します']) {
        await page.getByRole('button', { name: '行うことを足す', exact: true }).first().click()
        await page.getByRole('menuitem', { name: 'テキスト送信', exact: true }).click()
        await page.getByPlaceholder('送信する本文').fill(text)
      }
      const dialog = page.getByRole('dialog', { name: /選択肢 1/ })
      assert.equal(await dialog.getByRole('button', { name: '受付が完了しました', exact: true }).count(), 1)
      assert.equal(await dialog.getByRole('button', { name: '担当者からご案内します', exact: true }).count(), 1)
      assert.equal(await dialog.evaluate(el => el.scrollWidth > el.clientWidth + 1), false)
      await checkWidth(page)
      if (shots) await page.screenshot({ path: join(shots, `question-actions-${width}.png`), fullPage: true })
      await page.getByRole('button', { name: '決める', exact: true }).click()
      await page.getByText('押したあとに行うこと 2件', { exact: true }).waitFor()
    } finally { await page?.close(); await browser.close() }
  })
}
