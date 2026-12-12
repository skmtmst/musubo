import test from 'node:test'
import assert from 'node:assert/strict'
import { connectGuardBrowser } from './browser-session.mjs'
import scan from './owner-rules-browser.mjs'
import { assessAgainstBase } from './finding-comparison.mjs'

const scope = { route: '/fixture', width: 1152 }
const heading = title => `<header data-template-region="heading"><h1>${title}</h1><span data-page-heading-actions><button>追加</button><button>編集</button><button>削除</button></span></header>`
const dialog = title => `<div role="presentation" style="overflow:hidden;width:300px;height:200px"><div role="dialog" aria-label="${title}" style="width:300px;height:200px;box-shadow:0 0 10px black">窓の本文</div></div>`
const table = text => `<table><tr><td style="width:80px"><span style="display:block;width:80px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${text}</span></td><td style="width:300px">余り</td></tr></table>`

test('実DOMの題・ラベル・全文を鍵にし、外枠移動を許し、正常な同名要素も重複として拒む', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 1152, height: 900 } })
    const body = heading('設定') + dialog('調整') + table('長い名前の通知設定を確認します')
    const measure = async html => {
      await page.setContent(`<main>${html}</main>`)
      return (await page.evaluate(scan)).filter(f => ['heading-secondary-count', 'shadow-clip', 'table-unused-space'].includes(f.kind))
    }
    const base = await measure(body)
    assert.deepEqual(base.map(f => f.kind).sort(), ['heading-secondary-count', 'shadow-clip', 'table-unused-space'])
    assert.ok(base.every(f => f.comparisonKey))
    const moved = await measure(`<section>${body}</section>`)
    assert.ok(moved.every(f => !base.some(b => b.target === f.target)))
    assert.equal(assessAgainstBase(moved, base, scope).existing.length, 3)
    const duplicates = await measure(body + heading('設定') + dialog('調整') + table('長い名前の通知設定を確認します'))
    assert.ok(duplicates.every(f => f.comparisonKey === null))
    const ambiguous = assessAgainstBase(duplicates, base, scope)
    assert.ok(ambiguous.failures.length + ambiguous.needsReview.length > 0)
    // 正常な同名の見出し操作列も、DOMの一意性確認の対象に含める。
    const healthyDuplicate = await measure('<section>' + body + '</section>' + heading('設定').replace('<button>編集</button><button>削除</button>', ''))
    assert.equal(healthyDuplicate.find(f => f.kind === 'heading-secondary-count').comparisonKey, null)
    const result = assessAgainstBase(healthyDuplicate, base, scope)
    assert.ok(result.needsReview.some(f => f.kind === 'heading-secondary-count'))
    const unnamed = await measure(dialog(''))
    assert.ok(unnamed.every(f => f.comparisonKey === null))
  } finally { await browser.close() }
})
