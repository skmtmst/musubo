import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { chromium } from '@playwright/test'

/**
 * お知らせが2枚続いても、くっつかない・空きすぎない。
 * すき間を付けるのは並べる側（余白のクラス・縦の並び・型の段）で、お知らせの共通CSSはそれを打ち消さない。
 */
const read = (name) => readFileSync(new URL(name, import.meta.url), 'utf8').replace(/:global\(((?:[^()]|\([^()]*\))+)\)/g, '$1')
// 本物のクラス名はファイルごとに別になる。ここでは型の .content とかぶらないように名前を分ける。
const notice = read('../../src/components/shared/notice.module.css').replace(/\.content\b/g, '.noticeContent')
const templates = read('../../src/components/templates/page-templates.module.css')
const inboxList = read('../../src/components/shared/inbox-list.module.css')
const base = `:root{--polish-space-field:12px;--polish-space-card:16px;--polish-space-section:24px}*{box-sizing:border-box}body{margin:0}
@layer utilities{.mb-4{margin-bottom:16px}.mt-3{margin-top:12px}.space-y-4>:not(:last-child){margin-block-end:16px}}`
const card = (className = '') => `<div class="notice ${className}" data-design-part="notice">お知らせ</div>`
const cases = [
  ['下の余白のクラス', card('mb-4') + card('mb-4'), '', 16],
  ['上の余白のクラス', card('mt-3') + card('mt-3'), '', 12],
  ['縦の並び', card() + card(), 'space-y-4', 16],
  ['一覧の知らせの段', card() + card(), 'explanation', 12],
  ['一覧の本文', card() + card(), 'content', 12],
  ['一覧の本文（次が余白0の表）', card() + '<div class="notice" style="margin:0">表</div>', 'content', 12],
  ['受信箱の会話', card() + card(), 'conversation', 12],
  ['受信箱の返信欄', card() + card(), 'inboxComposer', 12],
  ['受信箱の一覧', card() + card(), 'channelRows', 12],
  ['予約の本文', card() + card(), 'bookingContent', 12],
  ['頁の本文（すき間を持つ段に余白のクラスが重なる）', card('mb-4') + card('mb-4'), 'pageContent', 16],
]

test('お知らせが2枚続いても、すき間がそろう', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 1152, height: 800 } })
    for (const sheets of [[notice, templates, inboxList], [templates, inboxList, notice]]) {
      for (const [name, body, wrap, expected] of cases) {
        await page.setContent(`<html><head>${[...sheets, base].map((css) => `<style>${css}</style>`).join('')}</head><body><div class="${wrap}" data-selected>${body}</div></body></html>`)
        const gap = await page.evaluate(() => {
          const [first, second] = [...document.querySelectorAll('.notice')].map((node) => node.getBoundingClientRect())
          return second.top - first.bottom
        })
        assert.equal(gap, expected, name)
      }
    }
  } finally {
    await browser.close()
  }
})
