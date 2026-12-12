import test from 'node:test'
import assert from 'node:assert/strict'
import { connectGuardBrowser } from './browser-session.mjs'
import scan from './owner-rules-browser.mjs'

test('縮小・拡大した影は画面座標で測り、1pxの本当の切れは検出する', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage()
    for (const scale of [0.5, 2]) for (const nested of [false,true]) {
      const padding = nested ? 20 : 20*scale
      const width = nested ? 100 : 100*scale, height = nested ? 60 : 60*scale
      await page.setContent(`<main><section role="dialog" style="zoom:${nested?scale:1};overflow:hidden;width:${width}px;height:${height}px;padding:${padding}px"><div style="zoom:${nested?1:scale};width:100px;height:60px;box-shadow:0 0 10px #0004"></div></section></main>`)
      const clips = () => page.evaluate(scan).then(rows => rows.filter(row => row.kind === 'shadow-clip'))
      assert.deepEqual(await clips(), [], `倍率${scale}・親も縮小${nested}で影全体が収まる`)
      await page.locator('section').evaluate((el, padding) => { el.style.padding = `${padding}px` }, padding - (nested ? 1/scale : 1))
      assert.equal((await clips()).length, 1, `倍率${scale}・親も縮小${nested}でも画面の1px切れを検知`)
    }
  } finally { await browser.close() }
})

test('友だちの承認済みボタン配置も、主1・副2と共通型の明示を守る', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage()
    const html = (layout, mode, primary=1, secondary=2, variant='secondary') => `<main><div data-page-template="list" data-template-layout="${layout}"><header data-template-region="heading"><span data-page-heading-actions ${mode ? 'data-heading-actions-presentation="buttons"' : ''}>${'<button data-variant="primary">作る</button>'.repeat(primary)}${`<button data-variant="${variant}">副操作</button>`.repeat(secondary)}</span></header></div></main>`
    const kinds = () => page.evaluate(scan).then(rows => rows.filter(row => row.kind.startsWith('heading-')).map(row => row.kind))
    await page.setContent(html('friends',true)); assert.deepEqual(await kinds(), [])
    for (const [layout, mode] of [['other',true],['friends',false]]) {
      await page.setContent(html(layout,mode)); assert.ok((await kinds()).includes('heading-secondary-style'))
    }
    await page.setContent(html('friends',true,1,3)); assert.ok((await kinds()).includes('heading-secondary-count'))
    await page.setContent(html('friends',true,2)); assert.ok((await kinds()).includes('heading-primary-count'))
    await page.setContent(html('friends',true,1,2,'danger')); assert.ok((await kinds()).includes('heading-secondary-style'))
  } finally { await browser.close() }
})
