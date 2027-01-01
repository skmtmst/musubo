import test from 'node:test'
import assert from 'node:assert/strict'
import { connectGuardBrowser } from './browser-session.mjs'
import scan from './pendec2-rules-browser.mjs'

test('card spill is detected only when its content is visible, and restoration is clean', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage()
    await page.setContent('<main><details><summary>設定</summary><section data-design-part="card" style="width:100px;border:1px solid"><div style="width:300px">本文</div></section></details></main>')
    assert.deepEqual(await page.evaluate(scan),[])
    await page.locator('details').evaluate(el=>{el.open=true})
    assert.ok((await page.evaluate(scan)).some(f=>f.kind==='cardspill'))
    await page.locator('section > div').evaluate(el=>{el.style.width='auto'})
    assert.deepEqual(await page.evaluate(scan),[])
  } finally { await browser.close() }
})
test('a scrollable board inside a card is measured by its visible frame, and real spills still fail', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage()
    const card = (frame, overflow) => `<main><section data-design-part="card" style="width:400px;height:200px;border:1px solid"><div style="${frame};${overflow}"><div style="width:380px;height:600px">盤</div></div></section></main>`
    const spills = async html => { await page.setContent(html); return (await page.evaluate(scan)).some(f=>f.kind==='cardspill') }
    assert.equal(await spills(card('height:180px','overflow:auto')), false)
    assert.equal(await spills(card('height:320px','overflow:auto')), true)
    assert.equal(await spills(card('height:180px','overflow:visible')), true)
    assert.equal(await spills(card('height:180px','overflow:hidden')), true)
    // 送れる枠の中にある送れない枠で切れた中身は、送っても読めない。
    const nested = inner => `<main><section data-design-part="card" style="width:400px;height:200px;border:1px solid"><div style="height:180px;overflow:auto"><div style="height:${inner};overflow:hidden"><div style="height:600px">盤</div></div></div></section></main>`
    assert.equal(await spills(nested('100px')), true)
    assert.equal(await spills(nested('600px')), false)
  } finally { await browser.close() }
})
test('segmented choice has one selected option and every action has a name', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage()
    await page.setContent('<main><div data-segmented-control><button aria-pressed="true">開始</button><button aria-pressed="false">停止</button></div></main>')
    assert.deepEqual(await page.evaluate(scan),[])
    await page.locator('button').last().evaluate(el=>el.setAttribute('aria-pressed','true'))
    assert.ok((await page.evaluate(scan)).some(f=>f.kind==='segselected'))
    await page.locator('button').last().evaluate(el=>{el.setAttribute('aria-pressed','false');el.textContent=''})
    assert.ok((await page.evaluate(scan)).some(f=>f.kind==='segempty'))
    await page.locator('button').last().evaluate(el=>el.setAttribute('aria-label','停止'))
    assert.deepEqual(await page.evaluate(scan),[])
  } finally { await browser.close() }
})
test('radio segmented counts aria-checked, allows none and rejects two', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage()
    await page.setContent('<main><div data-segmented-control role="radiogroup"><button aria-pressed="true">未対応</button><button aria-pressed="false">対応済み</button></div></main>')
    assert.ok((await page.evaluate(scan)).some(f => f.kind === 'segselected'))
    await page.setContent('<main><div data-segmented-control role="radiogroup" aria-label="対応状況"><button role="radio" aria-checked="true">未対応</button><button role="radio" aria-checked="false">対応済み</button></div></main>')
    assert.deepEqual(await page.evaluate(scan),[])
    await page.locator('button').first().evaluate(el=>el.setAttribute('aria-checked','false'))
    assert.deepEqual(await page.evaluate(scan),[])
    await page.locator('button').evaluateAll(els=>els.forEach(el=>el.setAttribute('aria-checked','true')))
    assert.ok((await page.evaluate(scan)).some(f=>f.kind==='segselected'))
    await page.locator('div').evaluate(el=>el.setAttribute('role','group'))
    await page.locator('button').evaluateAll(els=>els.forEach(el=>{el.removeAttribute('role');el.removeAttribute('aria-checked');el.setAttribute('aria-pressed','false')}))
    assert.ok((await page.evaluate(scan)).some(f=>f.kind==='segselected'))
  } finally { await browser.close() }
})
