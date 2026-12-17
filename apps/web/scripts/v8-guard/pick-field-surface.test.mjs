import test from 'node:test'
import assert from 'node:assert/strict'
import { connectGuardBrowser } from './browser-session.mjs'
import { openPage } from './browser-env.mjs'
import { stubApi } from './speed-budget.mjs'
import { mockFetch } from './mock-local.mjs'
import { styleDashboardMock } from '../../../../scripts/visual-qa/style-dashboard-mock.mjs'

// 道具の段の日付の欄と選ぶ欄の、計算後の地・枠・影を比べる。
// 文字を打つ日付は平ら、押して選ぶ欄は共通の白い薄い勾配。枠・影はそろえる。
function toolbarSurfaces() {
  const date = [...document.querySelectorAll('button')].find((b) => /月\d+日/.test(b.innerText || ''))
  const pick = document.querySelector('[data-entity-picker-field] [data-choice-field]')
  if (!date || !pick) return { date: null, pick: null }
  // 勾配の中の、透明でも白でもない色（見える筋）だけ抜く。
  const visibleInk = (bgImage) => {
    if (!bgImage || bgImage === 'none') return []
    const inks = []
    const pattern = /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)|color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\)/g
    for (const m of bgImage.matchAll(pattern)) {
      const nums = m.slice(1).filter((v) => v !== undefined).map(Number)
      let r, g, b, a
      if (m[0].startsWith('color(')) { [r, g, b] = nums; a = nums[3] ?? 1; r *= 255; g *= 255; b *= 255 } else { [r, g, b] = nums; a = nums[3] ?? 1 }
      if (a > 0 && !(r === 255 && g === 255 && b === 255)) inks.push(m[0])
    }
    return inks
  }
  const surface = (el) => {
    const s = getComputedStyle(el)
    return {
      text: (el.innerText || '').slice(0, 16),
      ink: visibleInk(s.backgroundImage),
      image: s.backgroundImage,
      surface: el.getAttribute('data-choice-surface'),
      bgColor: s.backgroundColor,
      border: `${s.borderTopWidth} ${s.borderTopStyle}`,
      shadow: s.boxShadow,
    }
  }
  return { date: surface(date), pick: surface(pick) }
}

// 全画面の走査：押して選ぶ欄は指定の白い勾配、文字を打つ欄は平ら。
// 日付・選ぶ・探す・文字入力・絞り札。押下・hover・誤り・無効は別決まりなので数えない。
function sweepInk() {
  const els = [...document.querySelectorAll(
    '[data-choice-field], [class*="date-field_field"], [class*="select_trigger"], [class*="text-field_field"], [class*="search_search"], .v6-filter-chip, button[aria-haspopup="menu"][aria-label^="よく使う絞り込み"]'
  )]
  const visibleInk = (bgImage) => {
    if (!bgImage || bgImage === 'none') return []
    const inks = []
    const pattern = /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)|color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\)/g
    for (const m of bgImage.matchAll(pattern)) {
      const nums = m.slice(1).filter((v) => v !== undefined).map(Number)
      let r, g, b, a
      if (m[0].startsWith('color(')) { [r, g, b] = nums; a = nums[3] ?? 1; r *= 255; g *= 255; b *= 255 } else { [r, g, b] = nums; a = nums[3] ?? 1 }
      if (a > 0 && !(r === 255 && g === 255 && b === 255)) inks.push(m[0])
    }
    return inks
  }
  const bad = []
  let count = 0
  let menus = 0
  for (const el of els.slice(0, 80)) {
    const r = el.getBoundingClientRect()
    if (r.width < 2 || r.height < 2) continue
    if (el.matches(':hover')) continue
    if (el.getAttribute('aria-pressed') === 'true') continue
    if (el.getAttribute('aria-invalid') === 'true' || el.hasAttribute('data-invalid') || el.disabled) continue
    count += 1
    const image = getComputedStyle(el).backgroundImage
    const ink = visibleInk(image)
    // 常設の選ぶ欄を集約した起動ボタンも、白い勾配の契約を同じ強さで測る。
    const isFilterMenu = el.matches('button[aria-haspopup="menu"][aria-label^="よく使う絞り込み"]')
    if (isFilterMenu) menus += 1
    const isChoice = isFilterMenu || el.getAttribute('data-choice-surface') === 'select'
    if (isChoice ? image !== 'linear-gradient(rgb(255, 255, 255), rgb(250, 250, 252))' : ink.length > 0) {
      bad.push({
        label: ((el.getAttribute('aria-label') || el.innerText || el.getAttribute('placeholder') || '').replace(/\s+/g, ' ')).slice(0, 24),
        cls: String(el.className.baseVal !== undefined ? '' : el.className).split(' ').map((c) => c.split('__')[0]).join(' ').slice(0, 60),
        ink, image, surface: isChoice ? 'select' : 'input',
      })
    }
  }
  return { count, menus, bad }
}

const SWEEP_ROUTES = [
  ['friends', '/friends'], ['broadcasts', '/broadcasts'], ['scenarios', '/scenarios'],
  ['templates', '/templates'], ['settings', '/settings'], ['hq', '/hq'], ['chats', '/chats'],
  ['booking', '/booking/bookings'], ['broadcast-new', '/broadcasts/new'], ['staff', '/staff'],
  // 一覧の絞り込みがメニューへ移っても、各機能の入力・選択欄を広く走査する。
  ['auto-replies', '/auto-replies', 1], ['forms', '/form-submissions', 1], ['reminders', '/reminders', 1],
]

test('全画面の選ぶ欄は白い勾配、文字を打つ欄は平ら', async () => {
  const browser = await connectGuardBrowser()
  try {
    const adapter = { newPage: async (options) => { const p = await browser.newPage(options); await stubApi(p, mockFetch); return p } }
    let total = 0
    let menuTotal = 0
    // 13画面の実測は28欄（うち集約先8個）。総数の下限（20超）と対象範囲を維持する。
    for (const [name, route, minCount = 0] of SWEEP_ROUTES) {
      const page = await openPage(adapter, { baseUrl: process.env.V8_GUARD_BASE || 'http://127.0.0.1:4310', route, width: 1440, stable: true, requireSuccess: true })
      try {
        const found = await page.evaluate(sweepInk)
        if (['friends', 'broadcasts', 'scenarios', 'hq', 'staff', 'auto-replies', 'forms', 'reminders'].includes(name)) assert.ok(found.menus >= 1, `${name}の集約先も測る`)
        assert.ok(found.count >= minCount, `${name}の欄を走査できる（${found.count}）`)
        total += found.count
        menuTotal += found.menus
        console.log(`${name}: fields=${found.count}, filter menus=${found.menus}`)
        assert.deepEqual(found.bad, [], `${name}の欄の地が役割と一致する`)
        const triggers = page.locator('button[aria-haspopup="menu"][aria-label^="よく使う絞り込み"]:visible')
        for (const trigger of await triggers.all()) {
          const saved = await trigger.getAttribute('style')
          await trigger.evaluate(el => el.style.setProperty('background-image', 'none', 'important'))
          assert.ok((await page.evaluate(sweepInk)).bad.some(item => item.label.startsWith('よく使う絞り込み')), `${name}の集約先の勾配を消す故障`)
          await trigger.evaluate((el, value) => value === null ? el.removeAttribute('style') : el.setAttribute('style', value), saved)
          assert.deepEqual((await page.evaluate(sweepInk)).bad, [], `${name}の集約先を復元`)
        }
      } finally {
        await page.close().catch(() => {})
      }
    }
    assert.ok(menuTotal > 0, '集約先のメニューも走査する（消して旧範囲だけに戻さない）')
    console.log(`surface sweep: fields=${total}, filter menus=${menuTotal}`)
    assert.ok(total > 20, `欄を数えていない（${total}）`)
  } finally {
    await browser.close()
  }
})

for (const style of ['restaurant', 'salon', 'consult', 'lesson']) {
  test(`店の道具の段は日付と選ぶ欄が同じ白い地・枠・影（${style}）`, async () => {
    styleDashboardMock('PUT', '/api/dashboard/style', new URLSearchParams(), { style })
    const browser = await connectGuardBrowser()
    let page
    try {
      const adapter = { newPage: async (options) => { const p = await browser.newPage(options); await stubApi(p, mockFetch); return p } }
      page = await openPage(adapter, { baseUrl: process.env.V8_GUARD_BASE || 'http://127.0.0.1:4310', route: '/', width: 1440, stable: true, requireSuccess: true })
      const found = await page.evaluate(toolbarSurfaces)
      assert.ok(found.date, '日付の欄がある（消して違反0にしない）')
      assert.ok(found.pick, '選ぶ欄がある（消して違反0にしない）')
      assert.equal(found.pick.surface, 'select', '選ぶ欄の役割が付いている')
      assert.equal(found.pick.image, 'linear-gradient(rgb(255, 255, 255), rgb(250, 250, 252))', `選ぶ欄は白い薄い勾配（${found.pick.text}）`)
      assert.deepEqual(found.date.ink, [], `日付の欄の地に筋が無い（${found.date.text}）`)
      assert.equal(found.pick.bgColor, found.date.bgColor, '地の色が同じ')
      assert.equal(found.pick.border, found.date.border, '枠が同じ')
      assert.equal(found.pick.shadow, found.date.shadow, '影が同じ')
    } finally {
      await page?.close().catch(() => {})
      await browser.close()
    }
  })
}
