import test from 'node:test'
import assert from 'node:assert/strict'
import { templatePage, capture } from './templates-lane-helper.mjs'
for (const kind of ['rich_message', 'rich_video']) for (const width of [1152, 1440]) test(`${kind}の見え方に説明カードを重ねない ${width}`, async () => {
  const { browser, page } = await templatePage(`/templates/edit?kind=${kind}`, width)
  try {
    await page.getByRole('heading', { name: kind === 'rich_video' ? 'リッチビデオを作る' : 'リッチメッセージを作る' }).waitFor()
    const launch = page.getByRole('button', { name: /プレビューを見る|LINE.*見え方/ })
    if (await launch.isVisible()) await launch.click()
    await page.getByRole('heading', { name: '届き方', exact: true }).waitFor()
    assert.equal(await page.getByRole('heading', { name: /との違い/ }).count(), 0)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await capture(page, `0d7e328b-${kind}`, width)
  } finally { await page.close(); await browser.close() }
})

for (const [width, height] of [[1280, 800], [1440, 900], [1152, 720]]) test(`予約の見本は横幅を保ち、操作の手前まで縦に伸びて残りだけ中で送れる ${width}`, async () => {
  const { browser, page } = await templatePage('/booking/staff/new', width)
  try {
    await page.setViewportSize({ width, height })
    await page.getByRole('textbox', { name: 'スタッフ名（管理画面での呼び名）', exact: false }).fill('見本のスタッフ')
    const launch = page.getByRole('button', { name: '予約画面での見え方を見る', exact: true })
    if (await launch.isVisible()) await launch.click()
    const frame = page.locator('[data-line-preview-part="device-frame"]:visible')
    await frame.waitFor()
    const inspect = () => frame.evaluate(async phone => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      const rect = phone.getBoundingClientRect(), content = phone.querySelector('[data-phone-preview-content]')
      const root = phone.closest('[data-liff-phone-frame]'), area = root.closest('aside, [role="dialog"]')
      const below = [...area.querySelectorAll('a, button')].filter(el => !root.contains(el) && el.getBoundingClientRect().top > rect.top && el.getBoundingClientRect().width > 0)
      content.scrollTop = content.scrollHeight
      const samples = []
      for (let i = 0; i < 15; i++) { await new Promise(requestAnimationFrame); samples.push(phone.getBoundingClientRect().height) }
      return { width: rect.width, height: rect.height, cssHeight: parseFloat(getComputedStyle(phone).height), top: rect.top, bottom: rect.bottom, viewport: innerHeight,
        overflow: content.scrollHeight > content.clientHeight + 1, scrolled: content.scrollTop > 0,
        actionsVisible: below.every(el => el.getBoundingClientRect().bottom <= innerHeight + 1), stable: Math.max(...samples) - Math.min(...samples) }
    })
    await page.waitForTimeout(150)
    const first = await inspect()
    assert.ok(first.cssHeight >= 410, '短い器が下限')
    assert.ok(first.top >= 0 && first.bottom <= height + 1, '器の全体が見える')
    assert.ok(first.actionsVisible, '見本の下の確認操作も見える')
    assert.ok(!first.overflow || first.scrolled, '長い部分だけ内部で送れる')
    assert.ok(first.stable < 1, '自然高測定で伸縮を繰り返さない')
    if (width === 1440) assert.ok(first.cssHeight > 410, '余裕があれば実際に縦へ伸びる')
    await page.setViewportSize({ width, height: height + 160 })
    await page.waitForTimeout(150)
    const taller = await inspect()
    assert.ok(Math.abs(taller.width - first.width) < 1, '高さを増やしても横幅は変わらない')
    assert.ok(taller.height >= first.height - 1, '高さの余裕を利用できる')
  } finally { await page.close(); await browser.close() }
})

test('短い編集画面は長い見本を伸ばしても保存操作の見える高さを残す', async () => {
  const { browser, page } = await templatePage('/templates/edit?id=template-2', 1440)
  try {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.getByRole('textbox', { name: '本文', exact: true }).fill('ご予約ありがとうございます。\n'.repeat(80))
    const footer = page.locator('[data-page-template="create"] [data-template-region="footer"]')
    await footer.waitFor()
    await page.waitForTimeout(200)
    const metrics = await footer.evaluate(el => { const parents = []; for (let p = el.parentElement; p; p = p.parentElement) parents.push({tag:p.tagName,pad:getComputedStyle(p).paddingBottom,scroll:p.scrollTop}); return { bottom: el.getBoundingClientRect().bottom, height: innerHeight, parents } })
    console.log('保存操作の可視範囲', metrics)
    assert.ok(metrics.bottom <= metrics.height, `保存の帯を画面内に保つ ${JSON.stringify(metrics)}`)
    assert.equal(await page.getByRole('button', { name: '下書きを保存', exact: true }).isVisible(), true)
  } finally { await page.close(); await browser.close() }
})
