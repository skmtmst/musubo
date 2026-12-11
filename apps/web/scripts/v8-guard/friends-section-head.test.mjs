import './friends-search-readable.test.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { connectGuardBrowser } from './browser-session.mjs'
import { openFriendsHq, shot } from './friends-hq-fixture.mjs'

async function measure(page) {
  return page.evaluate(() => {
    const nav = document.querySelector('nav[aria-label="友だちの画面"]')
    const row = nav?.parentElement
    const heading = nav?.closest('[data-page-template="list"]')?.querySelector('[data-template-region="heading"]')
    const actions = heading?.querySelector('[data-page-heading-actions]')
    if (!nav || !row || !heading || !actions) return { valid: false }
    const n = nav.getBoundingClientRect(), h = heading.getBoundingClientRect()
    const controls = [...actions.querySelectorAll('button,a[href]')].filter(el => el.getBoundingClientRect().width > 0)
    return { valid: controls.length > 0 && controls.every(el => {
      const a = el.getBoundingClientRect()
      const overlap = Math.min(a.right,n.right) > Math.max(a.left,n.left) && Math.min(a.bottom,n.bottom) > Math.max(a.top,n.top)
      return !overlap && a.left >= h.left && a.right <= Math.min(h.right,innerWidth)
    }), line: parseFloat(getComputedStyle(nav).borderBottomWidth),
    rowLine: parseFloat(getComputedStyle(row).borderBottomWidth) }

  })
}
for (const width of [1152, 1440]) for (const [name, route] of [
  ['list', '/friends'], ['merged', '/friends?tab=merged'], ['duplicates', '/friends?tab=duplicates'], ['uid', '/friends/migrations?tab=uid'],
]) test(`友だちのタブと操作・下線 ${name} ${width}`, async () => {
  const browser = await connectGuardBrowser()
  let page
  try {
    page = await openFriendsHq(browser, route, width)
    await page.locator('nav[aria-label="友だちの画面"]').waitFor()
    const good = await measure(page)
    assert.equal(good.valid, true, JSON.stringify(good))
    assert.ok(good.line >= 1, JSON.stringify(good))
    assert.equal(good.rowLine, 0, 'タブ以外へ線を伸ばさない')
    await shot(page, `c763070c-${name}`, width)
    const nav = page.locator('nav[aria-label="友だちの画面"]')
    await nav.evaluate(el => el.style.borderBottomWidth = '0')
    assert.equal((await measure(page)).line, 0, '下線を消すと検知する')
    await nav.evaluate(el => { el.style.borderBottomWidth = ''; el.parentElement.style.borderBottom = '1px solid black' })
    assert.equal((await measure(page)).rowLine, 1, 'タブの外へ線を伸ばすと検知する')
    await nav.evaluate(el => { el.parentElement.style.borderBottom = ''; const button = el.closest('[data-page-template="list"]').querySelector('[data-template-region="heading"]').querySelector('[data-page-heading-actions] :is(button,a[href])'); const r = el.getBoundingClientRect(), b = button.getBoundingClientRect(); button.style.transform = `translate(${r.left-b.left}px,${r.top-b.top}px)` })
    assert.equal((await measure(page)).valid, false, '操作をタブへ重ねると検知する')
  } finally { await page?.close(); await browser.close() }
})
