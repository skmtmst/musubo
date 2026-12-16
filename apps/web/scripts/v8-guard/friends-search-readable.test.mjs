import test from 'node:test'
import assert from 'node:assert/strict'
import { connectGuardBrowser } from './browser-session.mjs'
import { openFriendsHq, shot } from './friends-hq-fixture.mjs'
import { scanListSkeleton } from './list-skeleton-scan.mjs'
for (const width of [1024,1152,1440]) test(`友だち検索の見本文字と包みの最小幅 ${width}`, async () => {
  const browser = await connectGuardBrowser(); let page
  try {
    page = await openFriendsHq(browser,'/friends',width)
    const result = await page.evaluate(scanListSkeleton)
    assert.deepEqual(result.failures, [], JSON.stringify(result.examples))
    await shot(page,'friends-readable',width)
    await page.getByRole('searchbox', { name: '名前・LINE名・タグ・メモで探す' }).evaluate(input => {
      input.style.flex = '0 0 40px'; input.style.width = '40px'; input.style.maxWidth = '40px'
    })
    const bad = await page.evaluate(scanListSkeleton)
    assert.ok(bad.failures.includes('B-191 探す欄の見本文字切れ'),'検索を狭めると同じ基準で検知する')
  } finally { await page?.close(); await browser.close() }
})
