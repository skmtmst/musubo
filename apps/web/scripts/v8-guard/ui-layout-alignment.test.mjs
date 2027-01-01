import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { connectGuardBrowser } from './browser-session.mjs'

/* 追加決まり1: 操作の段は左（アカウント接続の次の操作は右）。本物のCSSを実ブラウザで測る。 */
const web = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')
const globals = web('src/app/globals.css')
const sheets = {
  sns: web('src/v8/settings/sns/sns.module.css'),
  delivery: web('src/v8/settings/delivery/delivery.module.css'),
  accountNew: web('src/v8/account-new/register.module.css'),
  identity: web('src/v8/settings/ec-commerce/identity.module.css'),
  participants: web('src/v8/webinar-edit/participants.module.css'),
}
const html = (sheet, cls, button) =>
  `<style>${globals}${sheets[sheet]}body{margin:0}</style><div data-theme="v8"><main style="width:640px"><div class="${cls}"><button>${button}</button></div></main></div>`
const gaps = (page) => page.evaluate(() => {
  const box = document.querySelector('main > div').getBoundingClientRect()
  const btn = document.querySelector('button').getBoundingClientRect()
  return { left: btn.left - box.left, right: box.right - btn.right, btnWidth: btn.width, boxWidth: box.width }
})

for (const [name, sheet, cls, button] of [
  ['SNSの操作は左', 'sns', 'actions', 'Instagramにログインして続ける'],
  ['配達接続の操作は左', 'delivery', 'actions', 'つなぐ'],
  ['名寄せの続き読み込みは左', 'identity', 'more', '続きを読む'],
  ['参加者の続き読み込みは左', 'participants', 'more', '続きを読む'],
]) {
  test(`${name}（中央に戻すと赤）`, async () => {
    const browser = await connectGuardBrowser()
    try {
      const page = await browser.newPage({ viewport: { width: 800, height: 600 } })
      await page.setContent(html(sheet, cls, button))
      const good = await gaps(page)
      assert.ok(good.btnWidth < good.boxWidth - 40, `ボタンが段いっぱいに広がっている: ${JSON.stringify(good)}`)
      assert.ok(good.left < good.right - 20, `左に寄っていない: ${JSON.stringify(good)}`)
      // 感度の証拠：中央に戻すと赤になる。
      const fault = await page.addStyleTag({ content: `main > div{justify-content:center!important;align-items:center!important}` })
      const broken = await gaps(page)
      assert.ok(!(broken.left < broken.right - 20), `中央でも通ってしまう: ${JSON.stringify(broken)}`)
      await fault.evaluate((el) => el.remove())
      assert.deepEqual(await gaps(page), good)
    } finally { await browser.close() }
  })
}

test('アカウント接続の次の操作は右（中央に戻すと赤）', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } })
    await page.setContent(html('accountNew', 'connectionNav', '次のステップ'))
    const good = await gaps(page)
    assert.ok(good.btnWidth < good.boxWidth - 40, `ボタンが段いっぱいに広がっている: ${JSON.stringify(good)}`)
    assert.ok(good.right < good.left - 20, `右に寄っていない: ${JSON.stringify(good)}`)
    const fault = await page.addStyleTag({ content: `main > div{justify-content:center!important}` })
    const broken = await gaps(page)
    assert.ok(!(broken.right < broken.left - 20), `中央でも通ってしまう: ${JSON.stringify(broken)}`)
    await fault.evaluate((el) => el.remove())
    assert.deepEqual(await gaps(page), good)
  } finally { await browser.close() }
})

const pickTiles = web('src/components/shared/media-pick-tile.module.css')
test('画像を選ぶ並びは、入る枚数だけ並べて右端まで使う', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 800 } })
    const measure = () => page.evaluate(() => {
      const box = document.querySelector('.tiles').getBoundingClientRect()
      const tiles = [...document.querySelectorAll('.tiles > li')].map((el) => el.getBoundingClientRect())
      const row = tiles.filter((tile) => Math.abs(tile.top - tiles[0].top) < 1)
      return { perRow: row.length, gap: box.right - row.at(-1).right }
    })
    for (const [width, perRow] of [[752, 5], [640, 4], [480, 3]]) {
      await page.setContent(`<style>${globals}${pickTiles}body{margin:0}</style><div data-theme="v8"><main style="width:${width}px"><ul class="tiles">${'<li><span style="display:block;height:80px"></span></li>'.repeat(8)}</ul></main></div>`)
      const good = await measure()
      assert.equal(good.perRow, perRow, JSON.stringify({ width, good }))
      assert.ok(good.gap <= 6, `右が空いている: ${JSON.stringify({ width, good })}`)
    }
    await page.addStyleTag({ content: '.tiles{grid-template-columns:repeat(auto-fill,144px)!important}' })
    assert.ok((await measure()).gap > 6, '幅を決め打ちにした並びを見つけられない')
  } finally { await browser.close() }
})

const replySheet = web('src/v8/restaurant/google/google.module.css')
test('口コミの返信の操作は、390では左右とも同じ幅、広い幅では右に寄せる', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 800 } })
    await page.setContent(`<style>${globals}${replySheet}body{margin:0}</style><div data-theme="v8"><main style="margin:0 16px"><div class="replyActions"><button>下書きを保存</button><button>返信する</button></div></main></div>`)
    const measure = () => page.evaluate(() => {
      const box = document.querySelector('.replyActions').getBoundingClientRect()
      const [save, reply] = [...document.querySelectorAll('button')].map((el) => el.getBoundingClientRect())
      return { left: save.left - box.left, right: box.right - reply.right, diff: Math.abs(save.width - reply.width), sameRow: Math.abs(save.top - reply.top) < 1 }
    })
    const phone = await measure()
    assert.ok(phone.sameRow && Math.abs(phone.left) < 1 && Math.abs(phone.right) < 1 && phone.diff < 1, JSON.stringify(phone))
    await page.setViewportSize({ width: 1152, height: 800 })
    const wide = await measure()
    assert.ok(wide.sameRow && Math.abs(wide.right) < 1 && wide.left > 40, JSON.stringify(wide))
  } finally { await browser.close() }
})

test('来店スタンプの履歴の日時の列は、年から分までを切らずに出す', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 800 } })
    await page.setContent(`<style>${globals}body{margin:0}</style><div data-theme="v8"><div style="box-sizing:border-box;width:var(--tpl-stamp-history-date-w);padding-inline:var(--space-16)"><span style="display:block;overflow:hidden;white-space:nowrap;font-size:var(--text-body)">2026/12/24 12:34</span></div></div>`)
    const fit = await page.locator('span').evaluate((el) => el.clientWidth - el.scrollWidth)
    assert.ok(fit >= 0, `日時が${-fit}px切れる`)
  } finally { await browser.close() }
})
