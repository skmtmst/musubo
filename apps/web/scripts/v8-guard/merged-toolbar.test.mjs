import test from 'node:test'
import assert from 'node:assert/strict'
import { connectGuardBrowser } from './browser-session.mjs'
import { openFriendsHq, shot } from './friends-hq-fixture.mjs'
import { mockFetch } from './mock-local.mjs'

const UID_ITEMS = ['UID連携：すべて', 'UID連携：連携済み', 'UID連携：未連携・要確認']
async function uidItems(menu) {
  assert.deepEqual((await menu.locator('[role="menuitem"]:visible').allTextContents()).map(text => text.trim()), UID_ITEMS, 'UIDの3条件が欠けずに選べる')
}
async function unifiedToolbar(page) {
  return page.evaluate(() => {
    const labels = ['統合ユーザーを探す', '所属アカウントで絞り込む', '表示件数', 'よく使う絞り込み']
    const controls = labels.map(label => document.querySelector(`[aria-label="${label}"]`))
    if (controls.some(el => !el)) return false
    const toolbar = controls[0].closest('[data-shared-part="list-toolbar"]')
    if (!toolbar || controls.some(el => el.closest('[data-shared-part="list-toolbar"]') !== toolbar)) return false
    const rects = controls.map(el => el.getBoundingClientRect()), [search,...filters] = rects
    const box = toolbar.getBoundingClientRect()
    const inside = rects.every(r=>r.left>=box.left && r.right<=Math.min(box.right,innerWidth) && r.bottom<=box.bottom)
    const oneRow = (list) => Math.max(...list.map(r=>r.top)) - Math.min(...list.map(r=>r.top)) < 5
    // 白い板が1100px以上なら、検索から右端の件数まで4つを1段に並べる（友だちの4タブ共通の1段）。
    // 1100px未満の板だけ、検索を上の段に置き、絞り込みと件数を下の1段にまとめる。
    const board = toolbar.closest('[data-page-template]') ?? toolbar.closest('main')
    if (board.getBoundingClientRect().width >= 1100) return oneRow(rects) && inside
    return oneRow(filters) && search.bottom <= Math.min(...filters.map(r=>r.top)) && inside
  })
}
for (const width of [1152, 1440]) test(`統合ユーザーの操作帯とメニューのUID条件を実操作で確かめる ${width}`, async () => {
  const browser = await connectGuardBrowser(); let page
  const requests = []
  // 本番と同じUID条件の応答を返す。値を送らない故障では表示が変わらない。
  const apiFetch = async (method, path) => {
    const response = await mockFetch(method, path)
    const url = new URL(path, 'http://localhost')
    if (method === 'GET' && url.pathname === '/api/users-grouped' && response.status === 200) {
      const uid = url.searchParams.get('uid')
      requests.push(uid)
      const body = JSON.parse(response.body)
      if (uid === 'linked') body.data.rows = body.data.rows.filter(row => row.identityKeyKind === 'uid')
      if (uid === 'unlinked') body.data.rows = body.data.rows.filter(row => row.identityKeyKind !== 'uid')
      body.data.total = body.data.rows.length
      response.body = JSON.stringify(body)
    }
    return response
  }
  try {
    page = await openFriendsHq(browser, '/friends?tab=merged', width, apiFetch)
    await page.getByLabel('統合ユーザーを探す').waitFor()
    assert.equal(await unifiedToolbar(page), true)
    await shot(page, '1d07b87a', width)
    const trigger = page.getByRole('button', { name: /^よく使う絞り込み/ })
    await trigger.evaluate(el => el.style.transform = 'translateY(50px)')
    assert.equal(await unifiedToolbar(page), false, '別の行に戻すと検知する')
    await trigger.evaluate(el => el.style.removeProperty('transform'))
    assert.equal(await unifiedToolbar(page), true, '操作帯の復元')
    if (width === 1440) {
      // 広い板で検索だけを上の段に戻す（以前の2段の形）と検知する。
      const search = page.getByLabel('統合ユーザーを探す')
      await search.evaluate(el => el.style.transform = 'translateY(-50px)')
      assert.equal(await unifiedToolbar(page), false, '広い板で検索だけ別の段にすると検知する')
      await search.evaluate(el => el.style.removeProperty('transform'))
      assert.equal(await unifiedToolbar(page), true)
    }
    await trigger.click()
    const menu = page.getByRole('menu', { name: 'よく使う絞り込み', exact: true })
    await menu.waitFor()
    await uidItems(menu)
    // 各条件の欠落を、同じ存在確認が赤として検知する。
    for (const label of UID_ITEMS) {
      const item = menu.getByRole('menuitem', { name: label, exact: true })
      await item.evaluate(el => el.style.display = 'none')
      await assert.rejects(() => uidItems(menu), assert.AssertionError, `${label}の欠落を検知`)
      await menu.locator('[role="menuitem"]').filter({ hasText: label }).evaluate(el => el.style.removeProperty('display'))
      await uidItems(menu)
      console.log(`UID ${width}: ${label} missing rejected / restored`)
    }
    await page.keyboard.press('Escape')
    for (const [index, uid] of [[1, 'linked'], [2, 'unlinked'], [0, null]]) {
      await trigger.click()
      await uidItems(menu)
      const start = requests.length
      const response = page.waitForResponse(res => {
        const url = new URL(res.url())
        return url.pathname === '/api/users-grouped' && url.searchParams.get('uid') === uid
      })
      await menu.getByRole('menuitem', { name: UID_ITEMS[index], exact: true }).click()
      await response
      assert.ok(requests.slice(start).includes(uid), '選んだUID条件を一覧APIに渡す')
      await page.waitForFunction(expected => {
        const text = document.querySelector('main')?.innerText ?? ''
        return text.includes('見本 161') === expected.linked && text.includes('見本 113') === expected.unlinked
      }, { linked: uid !== 'unlinked', unlinked: uid !== 'linked' })
      await trigger.click()
      await uidItems(menu)
      assert.equal(await menu.getByRole('menuitem', { name: UID_ITEMS[index], exact: true }).getAttribute('aria-description'), '選択中')
      await page.keyboard.press('Escape')
    }
    assert.equal(await unifiedToolbar(page), true, '絞り込み解除後も操作帯に収まる')
  } finally { await page?.close(); await browser.close() }
})
