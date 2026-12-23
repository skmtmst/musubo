import test from 'node:test'
import assert from 'node:assert/strict'
import { connectGuardBrowser } from './browser-session.mjs'
import scan from './coupon-preview-browser.mjs'
import { readFileSync } from 'node:fs'

test('long coupon cards scroll to their action; flex shrinking that hides it fails and restoration passes', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage()
    await page.setContent('<div style="display:flex;flex-direction:column;width:300px;height:200px;overflow-y:auto"><article data-coupon-preview-state="ready" style="flex-shrink:0;overflow:hidden"><div style="height:300px">ガイド</div><button>クーポンを使用する</button></article></div>')
    assert.deepEqual(await page.evaluate(scan), [])
    await page.locator('article').evaluate(card => { card.style.flexShrink = '1' })
    assert.equal((await page.evaluate(scan))[0]?.kind, 'coupon-action-clipped')
    await page.locator('article').evaluate(card => { card.style.flexShrink = '0' })
    assert.deepEqual(await page.evaluate(scan), [])
  } finally { await browser.close() }
})

test('coupon fields keep the shared gap and short numeric width; spacing and width faults fail', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage()
    await page.setContent('<section data-design-part="card"><h2 id="coupon-basics">画像と特典</h2><div data-coupon-media-row style="display:grid;grid-template-columns:270px 1fr;gap:12px;width:700px"><div data-media-slot style="width:270px;height:100px"></div><div data-coupon-benefit><div data-form-row="compact" style="display:flex;gap:12px"><div style="width:176px">割引前</div><div style="width:176px">割引後</div></div><span data-short style="display:block;width:128px"><input type="number" id="benefit" style="width:100%"></span></div></div></section>')
    assert.deepEqual(await page.evaluate(scan), [])
    for (const [selector, property, fault, restored, kind] of [
      ['[data-coupon-media-row]', 'gridTemplateColumns', '1fr 1fr', '270px 1fr', 'coupon-media-gap'],
      ['[data-form-row="compact"]', 'justifyContent', 'space-between', '', 'coupon-compact-gap'],
      ['[data-short]', 'width', '400px', '128px', 'coupon-number-wide'],
    ]) {
      await page.locator(selector).evaluate((element, patch) => { element.style[patch.property] = patch.value }, { property, value: fault })
      assert.ok((await page.evaluate(scan)).some(finding => finding.kind === kind))
      await page.locator(selector).evaluate((element, patch) => { element.style[patch.property] = patch.value }, { property, value: restored })
      assert.deepEqual(await page.evaluate(scan), [])
    }
  } finally { await browser.close() }
})


test('a shared numeric error stays below its compact row; moving it into a column fails',async()=>{
 const browser=await connectGuardBrowser()
 try{
  const page=await browser.newPage()
  await page.setContent('<section data-design-part="card"><h2 id="coupon-basics">画像と特典</h2><div data-form-row="compact" style="display:flex;gap:12px"><div id="first"><span data-short style="display:block;width:128px"><input type="number" style="width:100%"></span></div><div><span data-short style="display:block;width:128px"><input type="number" style="width:100%"></span></div></div><p role="alert" style="width:400px">割引後の金額を確認してください</p></section>')
  assert.deepEqual(await page.evaluate(scan),[])
  await page.evaluate(()=>document.querySelector('#first').append(document.querySelector('[role="alert"]')))
  assert.ok((await page.evaluate(scan)).some(f=>f.kind==='coupon-compact-gap'))
  await page.evaluate(()=>document.querySelector('[data-form-row]').after(document.querySelector('[role="alert"]')))
  assert.deepEqual(await page.evaluate(scan),[])
 }finally{await browser.close()}
})

test('coupon action entry uses the shared border and starts at the heading edge',async()=>{
 const browser=await connectGuardBrowser()
 try{
  const page=await browser.newPage()
  for (const label of ['行うことを足す','タグ・スコアを足す']) {
  await page.setContent(`<section data-design-part="card" style="padding:24px"><h2 id="coupon-use-actions">使用時の処理</h2><button data-shared-button data-variant="secondary">${label}</button></section>`)
  assert.deepEqual(await page.evaluate(scan),[])
  await page.locator('button').evaluate(e=>{e.style.marginLeft='19px'})
  assert.ok((await page.evaluate(scan)).some(f=>f.kind==='coupon-action-start'))
  await page.locator('button').evaluate(e=>{e.style.marginLeft='';e.setAttribute('data-variant','text')})
  assert.ok((await page.evaluate(scan)).some(f=>f.kind==='coupon-action-start'))
  await page.locator('button').evaluate(e=>{e.setAttribute('data-variant','secondary')})
  assert.deepEqual(await page.evaluate(scan),[])
  }
 }finally{await browser.close()}
})

/* 作る画面の「名前とフォルダ」の行を、本物の共通部品の CSS で白い板の幅ごとに測る。
   1440（板 約1186）と 1152（板 約898）は同じ段に並び、板が狭い（700）ときは縦に積む。 */
const rowCss = readFileSync(new URL('../../src/components/shared/settings-form-card.module.css', import.meta.url), 'utf8').replace(/\.([A-Za-z][\w-]*)/g, '.sfc_$1')
const measureRow = () => {
  const name = document.querySelector('#name').getBoundingClientRect(), folder = document.querySelector('#folder').getBoundingClientRect()
  return { sameLine: Math.abs(name.top - folder.top) < 1 && folder.left >= name.right, stacked: folder.top >= name.bottom, wider: name.width > folder.width }
}
test('name and folder share one row on the 1440 and 1152 boards and stack on a narrow board; an early stacking rule fails', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 600 } })
    const html = (board, extra = '') => `<style>${rowCss}${extra}</style><div style="container: v8-page / inline-size; width:${board}px"><div style="padding:24px"><div class="sfc_nameFolderRow" data-form-row="name-folder"><input id="name" style="min-width:0"><select id="folder" style="min-width:0"></select></div></div></div>`
    for (const [board, together] of [[1186, true], [898, true], [700, false]]) {
      await page.setContent(html(board))
      const row = await page.evaluate(measureRow)
      if (together) assert.ok(row.sameLine && row.wider, `板 ${board}px で名前とフォルダが同じ段に並ぶ: ${JSON.stringify(row)}`)
      else assert.ok(row.stacked, `板 ${board}px では縦に積む: ${JSON.stringify(row)}`)
    }
    await page.setContent(html(898, '@container v8-page (width < 1100px) { .sfc_nameFolderRow { grid-template-columns: minmax(0, 1fr); } }'))
    assert.equal((await page.evaluate(measureRow)).sameLine, false)
  } finally { await browser.close() }
})
