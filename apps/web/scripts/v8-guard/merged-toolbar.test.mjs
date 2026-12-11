import test from 'node:test'
import assert from 'node:assert/strict'
import { connectGuardBrowser } from './browser-session.mjs'
import { openFriendsHq, shot } from './friends-hq-fixture.mjs'
async function unifiedToolbar(page) {
  return page.evaluate(() => {
    const labels = ['統合ユーザーを探す', 'UID連携で絞り込む', '所属アカウントで絞り込む', '表示件数']
    const controls = labels.map(label => document.querySelector(`[aria-label="${label}"]`))
    if (controls.some(el => !el)) return false
    const toolbar = controls[0].closest('[data-shared-part="list-toolbar"]')
    if (!toolbar || controls.some(el => el.closest('[data-shared-part="list-toolbar"]') !== toolbar)) return false
    const rects = controls.map(el => el.getBoundingClientRect()), [search,...filters] = rects
    const box = toolbar.getBoundingClientRect()
    return Math.max(...filters.map(r=>r.top)) - Math.min(...filters.map(r=>r.top)) < 5
      && search.bottom <= Math.min(...filters.map(r=>r.top))
      && rects.every(r=>r.left>=box.left && r.right<=Math.min(box.right,innerWidth) && r.bottom<=box.bottom)

  })
}
for (const width of [1152, 1440]) test(`統合ユーザーの検索・絞り込みは同じ操作帯の検索段・絞り込み段 ${width}`, async () => {
  const browser=await connectGuardBrowser(); let page
  try {
    page=await openFriendsHq(browser,'/friends?tab=merged',width)
    await page.getByLabel('統合ユーザーを探す').waitFor()
    assert.equal(await unifiedToolbar(page),true)
    await shot(page,'1d07b87a',width)
    await page.getByLabel('UID連携で絞り込む').evaluate(el=>el.style.transform='translateY(50px)')
    assert.equal(await unifiedToolbar(page),false,'別の行に戻すと検知する')
  } finally { await page?.close(); await browser.close() }
})
