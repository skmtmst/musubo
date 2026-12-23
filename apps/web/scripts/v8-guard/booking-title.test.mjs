import test from 'node:test'
import assert from 'node:assert/strict'
import { connectGuardBrowser } from './browser-session.mjs'
import { openPage } from './browser-env.mjs'
import { stubApi } from './speed-budget.mjs'
import { mockFetch } from './mock-local.mjs'
import { styleDashboardMock } from '../../../../scripts/visual-qa/style-dashboard-mock.mjs'

function clippedText() {
  return [...document.querySelector('[aria-label="台帳の盤"]').querySelectorAll('span,strong')]
    .filter(el => getComputedStyle(el).textOverflow === 'ellipsis' && el.scrollWidth > el.clientWidth + 1)
    .map(el => ({ text: el.textContent, title: el.title || el.closest('[title]')?.title || '' }))
}

for (const width of [1440, 1152, 1024]) test(`サロンの予約盤は省略全文と休みの読み上げを保つ ${width}`, async () => {
  styleDashboardMock('PUT', '/api/dashboard/style', new URLSearchParams(), { style: 'salon' })
  const browser = await connectGuardBrowser()
  let page
  try {
    const adapter = { newPage: async options => { const page = await browser.newPage(options); await stubApi(page, mockFetch); return page } }
    page = await openPage(adapter, { baseUrl: process.env.V8_GUARD_BASE || 'http://127.0.0.1:4310', route: '/', width, stable: true, requireSuccess: true })
    const board = page.getByRole('region', { name: '台帳の盤', exact: true })
    await board.waitFor()
    const rows = await page.evaluate(clippedText)
    assert.deepEqual(rows.filter(row => !row.title || !row.title.includes(row.text)), [])
    for (const menu of ['カット＋カラー', '縮毛矯正', 'ネイル', 'ジェルネイル', 'カット', 'パーマ', 'ヘッドスパ', 'カット＋ケア']) {
      const text = board.getByText(menu, { exact: true })
      assert.ok(await text.count(), `${menu}を消して違反0にしない`)
      assert.equal(await text.first().getAttribute('title'), menu, '入る幅でも元の全文を保持する')
    }
    const outside = await board.locator('button[data-booking-state]').evaluateAll(cards => cards.flatMap(card => {
      const b = card.getBoundingClientRect(), details = card.children[1], meta = details?.children[1]
      return [details?.firstElementChild, ...Array.from(meta?.children || [])].filter(Boolean).flatMap(el => { const r = el.getBoundingClientRect(); return r.width <= 0 || r.left < b.left - 1 || r.right > b.right + 1 ? [{ text: el.textContent, left: r.left, right: r.right, cardLeft: b.left, cardRight: b.right }] : [] })
    }))
    assert.deepEqual(outside, [], 'メニューと札を箱の外へ押し出さない')
    const rest = board.getByTitle(/予約は止めています/)
    assert.equal(await rest.count(), 1)
    const reading = await rest.ariaSnapshot()
    assert.ok(reading.includes('予約は止めています'), reading)
    const hidden = await rest.locator('.sr-only').evaluate(el => { const r = el.getBoundingClientRect(); return { width: r.width, height: r.height, position: getComputedStyle(el).position } })
    assert.ok(hidden.width <= 1 && hidden.height <= 1 && hidden.position === 'absolute', '全文は読み上げに残し、休みの見た目を崩さない')
    assert.equal(await rest.evaluate(el => !!el.closest('button,a,[role="button"]')), false, '休みは予約操作にしない')
    const target = board.getByText('カット＋カラー', { exact: true }).first()
    const fault = await target.evaluate(el => {
      const original = { title: el.title, text: el.textContent, maxInlineSize: el.style.maxInlineSize }
      el.style.maxInlineSize = '8px'
      return original
    })
    assert.ok((await page.evaluate(clippedText)).some(row => row.text === fault.text && row.title === fault.title), '狭い幅でもtitleで全文を保つ')
    await target.evaluate(el => el.removeAttribute('title'))
    assert.ok((await page.evaluate(clippedText)).some(row => row.text === fault.text && !row.title), 'title不足の再発を検知する')
    await target.evaluate((el, original) => { el.title = original.title; if (original.maxInlineSize) el.style.maxInlineSize = original.maxInlineSize; else el.style.removeProperty('max-inline-size') }, fault)
    assert.deepEqual((await page.evaluate(clippedText)).filter(row => !row.title), [])
  } finally { await page?.close(); await browser.close(); styleDashboardMock('PUT', '/api/dashboard/style', new URLSearchParams(), { style: 'standard' }) }
})


function menuListAlignment() {
  const box = element => { const r = element.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width } }
  const table = document.querySelector('table[aria-label="予約メニュー"]')
  const main = table?.closest('[data-template-region="content"]')?.parentElement
  const notice = [...document.querySelectorAll('[data-design-part="notice"]')].find(el => el.textContent.includes('上から並んだ順に'))
  const search = document.querySelector('input[aria-label="メニュー名で探す"]')
  const toolbar = search?.closest('[data-template-region="toolbar"]') ?? search?.parentElement?.parentElement
  const card = table?.closest('[data-design-part="card"]')
  const tabs = document.querySelector('[role="tablist"][aria-label="予約設定のタブ"]')
  if (![main, notice, search, toolbar, card, tabs].every(Boolean)) throw new Error('予約メニューの案内・検索・道具の枠・一覧・タブを全て測定する')
  const preceding = [tabs, ...[...document.querySelectorAll('button')].filter(el => el.textContent.trim() === 'LINEでの見え方を見る')].filter(el => el.getBoundingClientRect().width > 0)
  const leading = main.querySelector('[data-toolbar-leading]')
  const visibleLeading = leading?.getBoundingClientRect().width > 0 ? box(leading) : null
  return { main: box(main), notice: box(notice), toolbar: box(toolbar), search: box(search.parentElement), card: box(card), previousBottom: Math.max(...preceding.map(el => box(el).bottom)), leading: visibleLeading }
}
function assertMenuListAlignment(facts) {
  for (const key of ['notice', 'toolbar', 'card']) assert.ok(Math.abs(facts[key].left - facts.main.left - 24) <= 1, `${key}を列の線から24px内側へそろえる: ${JSON.stringify(facts)}`)
  assert.ok(facts.search.left >= facts.notice.left - 1 && facts.search.right <= facts.notice.right + 1, '検索の枠を道具と同じ内側へ収める')
  const gap = facts.notice.top - facts.previousBottom
  assert.ok(gap >= 7 && gap <= 17, `直前の表示面から案内を共通の8〜16pxで離す: ${gap}`)
  if (facts.leading) {
    assert.ok(Math.abs(facts.leading.left - facts.notice.left) <= 1, '畳んだ作成・フォルダ操作を案内と同じ左端に置く')
    if (Math.abs(facts.search.top - facts.leading.top) <= 1) assert.ok(Math.abs(facts.search.left - facts.leading.right - 8) <= 1, '同じ段の検索は操作欄の右へ共通の8pxで置く')
    else assert.ok(Math.abs(facts.search.left - facts.notice.left) <= 1, '折り返した検索は案内と同じ左端へそろえる')
  } else assert.ok(Math.abs(facts.search.left - facts.notice.left) <= 1, '広い幅の検索の枠を案内と同じ左端に置く')
}
for (const width of [1440, 1152]) test(`予約メニューの案内・道具・表の余白と左端をそろえる ${width}`, async () => {
  const browser = await connectGuardBrowser()
  let page
  try {
    page = await openPage(browser, { baseUrl: process.env.V8_GUARD_BASE || 'http://127.0.0.1:4310', route: '/booking/menus', width, stable: true, requireSuccess: true, apiFetch: async (method, path) => {
      const url = new URL(path, 'http://fixture.test')
      const response = await mockFetch(method, path)
      if (method === 'GET' && url.pathname === '/api/folders' && url.searchParams.get('kind') === 'booking_menu') return { status: 200, headers: {}, body: JSON.stringify({ success: true, data: [{ id: 'regular', kind: 'booking_menu', name: '定番', color: '#2563eb', accountId: 'visual-qa-account', revision: 1, displayOrder: 0 }], unfiledCount: 6 }) }
      return response
    } })
    await page.getByRole('table', { name: '予約メニュー', exact: true }).waitFor()
    const normal = await page.evaluate(menuListAlignment)
    assertMenuListAlignment(normal)
    const original = await page.evaluate(() => {
      const notice = [...document.querySelectorAll('[data-design-part="notice"]')].find(el => el.textContent.includes('上から並んだ順に'))
      const previous = notice.style.marginLeft
      notice.style.marginLeft = '-24px'
      return previous
    })
    const broken = await page.evaluate(menuListAlignment)
    assert.throws(() => assertMenuListAlignment(broken), '左余白を壊すと必ず落ちる')
    await page.evaluate(previous => {
      const notice = [...document.querySelectorAll('[data-design-part="notice"]')].find(el => el.textContent.includes('上から並んだ順に'))
      notice.style.marginLeft = previous
    }, original)
    assertMenuListAlignment(await page.evaluate(menuListAlignment))
    console.log('booking menu alignment', width, JSON.stringify(normal))
  } finally { await page?.close(); await browser.close() }
})
