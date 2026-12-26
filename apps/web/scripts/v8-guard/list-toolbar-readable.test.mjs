import test from 'node:test'
import assert from 'node:assert/strict'
import { expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { connectGuardBrowser } from './browser-session.mjs'
import { fitListSearchPlaceholder } from '../../src/components/shared/search-field-size.mjs'
import { scanListSkeleton } from './list-skeleton-scan.mjs'
import { fitListColumns } from '../../src/components/shared/list-column-sizing.mjs'
import { toolbarContentFit, fitToolbarWrap, measureToolbarOptionalWidth, fitToolbarOptionalWidth } from '../../src/components/shared/list-toolbar-fit.mjs'
import { fitSelectContent } from '../../src/components/shared/select-content-size.mjs'

test('numeric support columns reserve the full note instead of the old truncation budget', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage()
    await page.setContent(`<style>${css('data-table')}*{box-sizing:border-box}.frame{width:400px}table{width:100%;table-layout:fixed}td,th{padding:0 8px;font:13px sans-serif}td:nth-child(2),th:nth-child(2){width:44px}td:nth-child(3),th:nth-child(3){width:60px}span{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}</style><section data-page-template="list" data-list-skeleton="templates"><div class="frame" data-column-sizing="content"><table class="table"><thead><tr><th>名前</th><th>過去30日</th><th>操作</th></tr></thead><tbody><tr><td data-cell-grow><span data-list-name>決めごとの名前</span></td><td data-list-number><span>1,900</span><span>対象外 12 回</span></td><td><button>…</button></td></tr></tbody></table></div></section>`)
    const before = await page.locator('[data-list-number]').evaluate(el=>el.lastElementChild.scrollWidth>el.lastElementChild.clientWidth)
    assert.equal(before,true)
    await page.locator('.frame').evaluate(fitListColumns)
    assert.equal(await page.locator('[data-list-number]').evaluate(el=>el.lastElementChild.scrollWidth>el.lastElementChild.clientWidth),false)
    assert.equal(await page.locator('[data-list-number]').innerText(),'1,900\n対象外 12 回')
    await page.locator('[data-list-number]').evaluate(el=>el.removeAttribute('data-list-number'))
    await page.locator('.frame').evaluate(fitListColumns)
    assert.equal(await page.locator('tbody td').nth(1).evaluate(el=>el.lastElementChild.scrollWidth>el.lastElementChild.clientWidth),true)
  } finally { await browser.close() }
})
import scanFixPatterns from './fix-patterns-browser.mjs'
import scanVisualState from './visual-state-browser.mjs'

const read = name => readFileSync(new URL(name, import.meta.url), 'utf8')
const css = name => read(`../../src/components/shared/${name}.module.css`).replace(/:global\(([^)]+)\)/g, '$1')

test("list placeholders remain readable at both widths; fixed-width regression is detected", async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage()
    for (const width of [1440, 1152]) {
      await page.setViewportSize({ width, height: 900 })
      for (const placeholder of ['ルール名・言葉で探す', '成果地点の名前で探す', '名前・本文・差し込みで探す']) {
        await page.setContent(`<html data-theme="v8"><style>${read('../../src/app/globals.css')}\n${css('list-toolbar')}\n${css('search-field').replaceAll('.searchIcon', '.controlIcon').replaceAll('.search', '.controlSearch').replaceAll('.input', '.controlInput')}\n*{box-sizing:border-box} .toolbar{width:800px}</style><section data-list-skeleton><div class="toolbar" data-list-toolbar><div class="row1" data-toolbar-tools><div class="search" data-toolbar-search style="--list-search-width:160px"><div class="controlSearch"><svg style="width:16px;height:16px;flex:none"></svg><input type="search" class="controlInput" placeholder="${placeholder}"></div></div></div></div></section></html>`)
        await page.evaluate(() => document.fonts.ready)
        assert.ok((await page.evaluate(scanListSkeleton)).failures.includes('B-191 探す欄の見本文字切れ'))
        await page.locator('input').evaluate(fitListSearchPlaceholder)
        const searchShot = await page.locator('input').screenshot()
        await page.locator('input').evaluate(el => { el.type = 'text' })
        const textShot = await page.locator('input').screenshot()
        await page.locator('input').evaluate(el => { el.type = 'search' })
        assert.equal(Buffer.compare(searchShot, textShot), 0, 'type="search" must render the full placeholder identically to type="text" without cancel-button clipping')
        assert.deepEqual((await page.evaluate(scanListSkeleton)).failures, [])
        await page.locator('.toolbar').evaluate(el => { const optional = document.createElement('details'); optional.className = 'optional'; el.append(optional) })
        assert.equal(await page.locator('[data-toolbar-search]').evaluate(el => getComputedStyle(el).flexShrink), '1', 'optional tools must not restore the old flex:none search')
        await page.locator('[data-toolbar-search]').evaluate(el => { el.style.setProperty('min-width', '160px', 'important'); el.style.setProperty('flex-basis', '160px', 'important') })
        assert.ok((await page.evaluate(scanListSkeleton)).failures.includes('B-191 探す欄の見本文字切れ'))
      }
    }
  } finally { await browser.close() }
})

test('list columns give spare width to the name and remeasure changed data', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage()
    for (const columns of [false, true]) {
      await page.setContent(`<html><style>${read('../../src/app/globals.css')}\n${css('data-table')}\n*{box-sizing:border-box} .frame{width:700px} table{width:100%;table-layout:fixed} tr{height:52px} th,td{padding:0 8px;font:13px sans-serif} th:nth-child(2),td:nth-child(2){width:200px} th:nth-child(3),td:nth-child(3){width:160px} ${columns ? 'table,thead,tbody{display:block} tr{display:flex} th:first-child,td:first-child{flex:1 1 0}' : ''}</style><div class="frame" data-column-sizing="content"><table class="table"><thead><tr ${columns ? 'data-table-layout="columns"' : ''}><th>名前</th><th>追加先</th><th>操作</th></tr></thead><tbody><tr ${columns ? 'data-table-layout="columns"' : ''}><td data-cell-grow><span data-list-name>Google広告 夏キャンペーン</span></td><td><span>—</span></td><td><button style="width:36px;height:36px">…</button></td></tr></tbody></table></div></html>`)
      const width = () => page.locator('tbody td').first().evaluate(el => el.getBoundingClientRect().width)
      const before = await width()
      await page.locator('.frame').evaluate(fitListColumns)
      assert.ok(await width() > before + 100, 'short secondary values must release their spare width')
      const small = await page.locator('tbody td').nth(1).evaluate(el => el.getBoundingClientRect().width)
      await page.locator('tbody td').nth(1).evaluate(el => { el.firstElementChild.textContent = '未設定のアカウント' })
      await page.locator('.frame').evaluate(fitListColumns)
      const grown = await page.locator('tbody td').nth(1).evaluate(el => el.getBoundingClientRect().width)
      assert.ok(grown > small, `new content must grow back within its original budget (columns=${columns}, ${small}→${grown})`)
      assert.equal(await page.locator('td[data-cell-grow]').innerText(), 'Google広告 夏キャンペーン')
      await page.locator('tbody td').nth(1).evaluate(el => { el.innerHTML = '<span data-design-node="xRvDB" class="badge"><span style="display:block;overflow:hidden;text-overflow:ellipsis">計測済</span></span>' })
      await page.addStyleTag({ content: '.badge{display:inline-flex;padding:2px 8px;gap:8px;max-width:100%}.badge::before{content:"";width:6px;height:6px;flex:none}' })
      await page.locator('.frame').evaluate(fitListColumns)
      const badge = await page.locator('.badge > span').evaluate(el => ({ available: el.clientWidth, required: el.scrollWidth }))
      assert.ok(badge.available >= badge.required, 'the pseudo-element dot and its gap must not consume the label width')
      await page.locator('tbody td').nth(2).evaluate(el => { el.innerHTML = '<div style="display:flex;gap:8px"><button style="width:84px;height:32px;flex:none">登録する</button><button style="width:36px;height:36px;flex:none">…</button></div>' })
      await page.locator('.frame').evaluate(fitListColumns)
      const ops = await page.locator('tbody td').nth(2).evaluate(el => ({ available: el.clientWidth, required: el.scrollWidth }))
      assert.ok(ops.available >= ops.required, 'primary action and menu both keep their hit areas')
    }
  } finally { await browser.close() }
})

test('content-sized list selects stay readable; real band width decides chip collapse', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage()
    await page.setContent(`<html><style>${read('../../src/app/globals.css')}\n${css('select')}\n*{box-sizing:border-box} .band{display:flex;gap:8px;width:800px} .row{display:contents} .search{flex:0 1 240px;min-width:180px;--list-search-content-min:180px} .chips{width:400px;flex:none} .count{width:100px;flex:none}</style><section data-list-skeleton><div class="band" data-list-toolbar><div class="row"><div class="search" data-toolbar-search>検索</div><span class="chips" data-filter-width="400">状態</span><div class="content root"><button class="trigger"><span class="value" data-select-value>並び：件数が多い順</span><svg class="chevron"></svg></button></div><div class="count">件数</div></div></div></section></html>`)
    assert.ok((await page.evaluate(scanListSkeleton)).failures.includes('B-178 道具のはみ出し'))
    assert.equal((await page.locator('.band').evaluate(toolbarContentFit)).fits, false)
    await page.locator('.count').evaluate(el => { el.style.flexGrow = '1' })
    assert.equal((await page.locator('.band').evaluate(toolbarContentFit)).fits, false, 'a growing real control must still be counted')
    await page.locator('.count').evaluate(el => { el.style.flexGrow = '0' })
    await page.locator('.band').evaluate(el => { el.style.width = '1000px' })
    assert.equal((await page.locator('.band').evaluate(toolbarContentFit)).fits, true)
    assert.ok(!(await page.evaluate(scanListSkeleton)).failures.includes('B-191 選ぶ欄の文字切れ'))
    await page.locator('.root').evaluate(el => { el.className = 'standard root'; el.style.width = '100px' })
    assert.ok((await page.evaluate(scanListSkeleton)).failures.includes('B-191 選ぶ欄の文字切れ'))
    await page.locator('.root').evaluate(el => { el.className = 'content root'; el.style.width = '' })
    await page.locator('.root').evaluate(fitSelectContent)
    assert.ok(!(await page.evaluate(scanListSkeleton)).failures.includes('B-191 選ぶ欄の文字切れ'))
  } finally { await browser.close() }
})

test('a notice owns its full row; a zero-width tool band with clipped controls fails', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage()
    await page.setContent(`<html><style>${read('../../src/app/globals.css')}\n${css('list-toolbar')}\n*{box-sizing:border-box}</style><section data-list-skeleton data-template-region="toolbar"><div class="slots" data-list-toolbar data-toolbar-layout="slots" style="width:800px"><div data-design-part="notice">案内</div><div class="toolbar" data-list-toolbar data-toolbar-layout="band"><button style="width:100px;flex:none">探す</button></div></div></section></html>`)
    assert.ok(await page.locator('.toolbar').evaluate(el => el.getBoundingClientRect().width) > 100)
    assert.ok(!(await page.evaluate(scanListSkeleton)).failures.includes('B-178 道具の幅0'))
    await page.locator('.slots').evaluate(el => el.style.setProperty('flex-wrap', 'nowrap', 'important'))
    assert.ok((await page.evaluate(scanListSkeleton)).failures.includes('B-178 道具の幅0'))
  } finally { await browser.close() }
})

test('collapsed controls still wrap when their minimum widths cannot fit and return to one row', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage()
    await page.setContent(`<html><style>${read('../../src/app/globals.css')}\n${css('list-toolbar')}\n*{box-sizing:border-box}button{flex:none;width:150px;height:36px}</style><section data-list-skeleton><div class="slots" data-list-toolbar data-toolbar-layout="slots" style="width:852px"><div class="slotsRow"><button>作る</button><button>フォルダ</button><div class="searchSlot" data-toolbar-search style="--list-search-content-min:190px;--list-search-width:280px">検索</div><button>並び</button><button>件数</button><span class="filterChoices" data-filter-width="460"><button>状態</button></span></div></div></section></html>`)
    await page.addScriptTag({ content: toolbarContentFit.toString() })
    await page.locator('.slots').evaluate(fitToolbarWrap)
    assert.equal(await page.locator('.slots').getAttribute('data-toolbar-fit'), 'wrap')
    assert.ok(!(await page.evaluate(scanListSkeleton)).failures.includes('B-178 道具のはみ出し'))
    await page.locator('.slots').evaluate(el => { el.style.width = '1200px' })
    await page.locator('.slots').evaluate(fitToolbarWrap)
    assert.equal(await page.locator('.slots').getAttribute('data-toolbar-fit'), 'single')
    assert.ok(!(await page.evaluate(scanListSkeleton)).failures.includes('B-178 道具のはみ出し'))
  } finally { await browser.close() }
})

test('page size wrappers use the same readable width as their control', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage()
    await page.setContent(`<html><style>${read('../../src/app/globals.css')}\n${css('list-toolbar')}\n${css('select')}\n*{box-sizing:border-box}.oldCount{width:96px}.toolbar{width:300px}.trigger{height:36px}</style><section data-list-skeleton><div class="toolbar" data-list-toolbar><div class="trailing"><div class="oldCount" data-per-page-select><div class="root content"><button class="trigger" aria-haspopup="listbox"><span class="value" data-select-value>50 件表示</span><svg class="chevron"></svg></button></div></div></div></div></section></html>`)
    await page.locator('.root').evaluate(fitSelectContent)
    const sizes = await page.locator('[data-per-page-select]').evaluate(el => ({ wrapper: el.getBoundingClientRect().width, control: el.querySelector('button').getBoundingClientRect().width }))
    assert.ok(sizes.wrapper >= sizes.control)
    assert.ok(!(await page.evaluate(scanListSkeleton)).failures.includes('B-191 選ぶ欄の文字切れ'))
    await page.locator('[data-per-page-select]').evaluate(el => { el.style.width = '96px'; el.style.minWidth = '0' })
    const broken = await page.locator('[data-per-page-select]').evaluate(el => el.getBoundingClientRect().width < el.querySelector('button').getBoundingClientRect().width)
    assert.equal(broken, true)
  } finally { await browser.close() }
})

test('U1: timestamps stay on one line and their columns reserve the full current or previous year', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage()
    for (const flex of [false, true]) {
      await page.setContent(`<html><style>${read('../../src/app/globals.css')}\n${css('data-table')}\n${css('list-date-time')}\n*{box-sizing:border-box}.frame{width:700px}table{table-layout:fixed;width:100%}td,th{font:12px sans-serif;padding:0 8px} ${flex ? 'table,thead,tbody{display:block}tr{display:flex}td:first-child,th:first-child{flex:1 1 0}td:last-child,th:last-child{width:72px}' : ''}</style><div class="frame" data-column-sizing="content"><table class="table">${flex ? '' : '<colgroup><col><col style="width:72px"></colgroup>'}<thead><tr ${flex ? 'data-table-layout="columns"' : ''}><th>名前</th><th>更新</th></tr></thead><tbody><tr ${flex ? 'data-table-layout="columns"' : ''}><td data-cell-grow>夏のキャンペーン</td><td><span class="timestamp" data-list-date-time><span>09/30</span> <span>14:12</span></span></td></tr></tbody></table></div></html>`)
      const check = () => page.locator('[data-list-date-time]').evaluate(el => {
        const a = el.firstElementChild.getBoundingClientRect(), b = el.lastElementChild.getBoundingClientRect(), cell = el.closest('td'), c = getComputedStyle(cell)
        return { oneLine: Math.abs(a.y - b.y) < 1, gap: b.x - a.right, fits: el.getBoundingClientRect().width <= cell.clientWidth - parseFloat(c.paddingLeft) - parseFloat(c.paddingRight) + 1 }
      })
      await page.locator('.frame').evaluate(fitListColumns)
      assert.deepEqual(await check(), { oneLine: true, gap: 4, fits: true })
      await page.locator('.timestamp span').first().evaluate(el => el.textContent = '2025/10/01')
      await page.locator('.frame').evaluate(fitListColumns)
      assert.deepEqual(await check(), { oneLine: true, gap: 4, fits: true })
      await page.locator('.timestamp').evaluate(el => { el.style.flexWrap = 'wrap'; el.style.width = '48px' })
      assert.equal((await check()).oneLine, false, 'the former wrap must expose the regression')
    }
  } finally { await browser.close() }
})

test('U4: a sort keeps its visible current value; hiding it behind an icon is detected', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage()
    await page.setContent(`<html><style>${read('../../src/app/globals.css')}\n${css('list-toolbar')}\n${css('select')}</style><section data-list-skeleton><div class="toolbar" data-list-toolbar><span data-list-sort><div class="root content"><button class="trigger" aria-haspopup="listbox"><span class="value" data-select-value>並び：新しい順</span></button></div></span></div></section></html>`)
    assert.ok(!(await page.evaluate(scanListSkeleton)).failures.includes('U4 並びの現在値なし'))
    await page.locator('[data-select-value]').evaluate(el => el.style.visibility = 'hidden')
    assert.ok((await page.evaluate(scanListSkeleton)).failures.includes('U4 並びの現在値なし'))
    await page.locator('[data-select-value]').evaluate(el => { el.style.visibility = ''; el.style.color = 'transparent' })
    assert.ok((await page.evaluate(scanListSkeleton)).failures.includes('U4 並びの現在値なし'))
  } finally { await browser.close() }
})

test('U5: optional controls reserve the overflowing readable width and keep the adjacent control gap', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage()
    for (const width of [1440, 1152]) {
      await page.setViewportSize({ width, height: 900 })
      await page.setContent(`<html><style>${read('../../src/app/globals.css')}\n${css('list-toolbar')}\n*{box-sizing:border-box}button{height:36px;flex:none}</style><section data-list-skeleton><div class="toolbar" data-list-toolbar><span class="optional" data-toolbar-optional><span data-toolbar-optional-content><div style="width:150px"><button style="width:177px">報酬の決め方：すべて</button></div></span></span><button style="width:90px">計測中</button></div></section></html>`)
      await page.addScriptTag({ content: measureToolbarOptionalWidth.toString() })
      assert.ok((await page.evaluate(scanListSkeleton)).failures.includes('U5 道具の重なり'))
      await page.locator('[data-toolbar-optional]').evaluate(fitToolbarOptionalWidth)
      const gap = await page.locator('.toolbar').evaluate(el => { const [a,b] = [...el.querySelectorAll('button')].map(e=>e.getBoundingClientRect());return b.x-a.right })
      assert.ok(gap >= 0)
      assert.ok(!(await page.evaluate(scanListSkeleton)).failures.includes('U5 道具の重なり'))
      await page.locator('[data-toolbar-optional]').evaluate(el => el.style.setProperty('--toolbar-optional-width', '150px'))
      assert.ok((await page.evaluate(scanListSkeleton)).failures.includes('U5 道具の重なり'))
    }
  } finally { await browser.close() }
})

test('U6/V3: one-line KPI notes preserve the full title, actions and equal cells', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage()
    const card = (detail, action='') => `<div class="card" data-design-version="v8" data-kpi-presentation="band" data-kpi-detail-layout="single"><div class="head"><p class="label">未設定</p></div><p class="value"><span class="number" data-kpi-number>2</span></p><p class="detail" data-kpi-detail data-kpi-detail-present><span class="detailText" role="note" title="${detail}">${detail}</span>${action}</p></div>`
    for (const width of [1440, 1152, 1920]) {
      await page.setViewportSize({ width, height: 900 })
      await page.setContent(`<html><style>${read('../../src/app/globals.css')}\n${css('kpi-card')}\n${read('../../src/components/shared/kpi-band-v8.css')}\n*{box-sizing:border-box}</style><section data-page-template="list" data-list-skeleton style="width:520px"><div class="strip" data-kpi-strip data-kpi-presentation="band">${card('友だちになっても何も起きない', '<button type="button" class="link">未設定を見る</button>')}${card('「やり取りの記録」からやり直せます')}${card('空欄のまま送られます', '<a class="link" href="/edit">編集する</a>')}</div></section></html>`)
      const failures = (await page.evaluate(scanListSkeleton)).failures
      assert.ok(!failures.includes('U6 数の補足の切れ'))
      assert.ok(!failures.includes('U6 数の補足の折り返し'))
      assert.ok(!(await page.evaluate(scanFixPatterns)).findings.some(f=>f.reason.startsWith('KPI note')))
      assert.ok(!failures.includes('U6 数の行き先が同じ行'))
      const heights = await page.locator('.card').evaluateAll(es=>es.map(e=>e.getBoundingClientRect().height))
      assert.ok(heights.every(h=>h===heights[0]))
      await page.locator('button.link').evaluate(el=>el.addEventListener('click',()=>el.dataset.clicked='yes'))
      await page.locator('button.link').click()
      assert.equal(await page.locator('button.link').getAttribute('data-clicked'), 'yes')
      assert.equal(await page.locator('a.link').getAttribute('href'), '/edit')
      const note = page.locator('[role="note"]').first()
      assert.equal(await note.evaluate(el=>getComputedStyle(el).whiteSpace),'nowrap')
      assert.equal(await note.evaluate(el=>el.scrollWidth>el.clientWidth),true)
      await note.evaluate(el=>el.removeAttribute('title'))
      assert.ok((await page.evaluate(scanListSkeleton)).failures.includes('U6 数の補足の切れ'))
      await note.evaluate(el=>{el.title='別の補足'})
      assert.ok((await page.evaluate(scanListSkeleton)).failures.includes('U6 数の補足の切れ'))
      await note.evaluate(el=>{el.title=el.textContent;el.style.textOverflow='clip'})
      assert.ok((await page.evaluate(scanListSkeleton)).failures.includes('U6 数の補足の切れ'))
      await note.evaluate(el=>{el.style.textOverflow='ellipsis';el.style.whiteSpace='normal';el.style.overflow='visible'})
      await note.evaluate(el=>{el.style.whiteSpace='';el.style.overflow='';el.style.textOverflow=''})
      assert.ok(!(await page.evaluate(scanListSkeleton)).failures.some(rule=>rule.startsWith('U6')))
      await note.evaluate(el=>{el.closest('.card').dataset.kpiDetailLayout='qualifier';el.textContent='購読の数\n（再参加を含む）';el.title=el.textContent})
      assert.equal(await note.evaluate(el=>getComputedStyle(el).whiteSpace),'pre-line')
      assert.ok(!(await page.evaluate(scanListSkeleton)).failures.some(rule=>rule.startsWith('U6')))
    }
  } finally { await browser.close() }
})

test('V2: a collapsed folder reserves its readable selected width instead of a fixed narrow wrapper', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 1152, height: 900 } })
    const templateCss = read('../../src/components/templates/page-templates.module.css').replace(/:global\(([^)]+)\)/g, '$1')
    await page.setContent(`<html><style>${read('../../src/app/globals.css')}\n${templateCss}\n${css('select')}\n*{box-sizing:border-box}.tools{display:flex;gap:8px;width:852px}</style><div class="tools"><span class="collapsedSelect"><div class="root content" style="--list-select-content-width:240px"><button class="trigger" aria-haspopup="listbox"><span class="value" data-select-value>フォルダ：渋谷エリアのご案内</span><svg class="chevron"></svg></button></div></span><button>探す</button></div></html>`)
    const fit = () => page.locator('.collapsedSelect').evaluate(el => el.getBoundingClientRect().width >= el.querySelector('button').getBoundingClientRect().width)
    assert.equal(await fit(), true)
    await page.locator('.collapsedSelect').evaluate(el => { el.style.width='150px';el.style.minWidth='0' })
    assert.equal(await fit(), false, 'the former narrow wrapper must be exposed')
  } finally { await browser.close() }
})

test('named overflow measures its tools, not free space reserved for the rightmost action', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage()
    await page.setContent(`<style>${read('../../src/app/globals.css')}\n${css('list-toolbar')}\n*{box-sizing:border-box}button{height:36px;flex:none}</style><div class="toolbar" style="width:800px"><button style="width:200px">検索</button><details class="optional" data-toolbar-optional data-toolbar-overflow-group open><summary>条件</summary><div data-toolbar-optional-content><button style="width:160px">配信日</button><button style="width:140px">保存する</button><span class="slotsEnd"><button style="width:120px">保存した検索</button></span></div></details></div>`)
    await page.addScriptTag({ content: measureToolbarOptionalWidth.toString() })
    const measuredWidth = await page.locator('details').evaluate(fitToolbarOptionalWidth)
    assert.ok(measuredWidth > 0)
    assert.equal((await page.locator('.toolbar').evaluate(toolbarContentFit)).fits,true)
    await page.locator('.toolbar').evaluate(el=>el.style.width='740px')
    assert.equal(await page.locator('details').evaluate(fitToolbarOptionalWidth), measuredWidth)
    assert.equal((await page.locator('.toolbar').evaluate(toolbarContentFit)).fits,true)
    await page.locator('.toolbar').evaluate(el=>el.style.width='500px')
    assert.equal((await page.locator('.toolbar').evaluate(toolbarContentFit)).fits,false)
  } finally { await browser.close() }
})

test('explicit picker widths remain readable in a flex toolbar; allowing shrink clips the same labels', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage()
    const fields = [['タグ：すべて',119],['担当者：すべて',132],['シナリオ：すべて',147]]
    const summary = fields.map(([label,width]) => `<div data-entity-picker-field style="width:${width}px;max-width:100%;flex-shrink:0"><div class="field" data-empty><span class="fieldValue"><span class="fieldPlaceholder">${label}</span></span><span class="fieldAction"><svg width="16" height="16"></svg></span></div></div>`).join('')
    await page.setContent(`<html><style>${css('entity-picker')}*{box-sizing:border-box}:root{--tpl-picker-gap:4px;--tpl-picker-field-pad:8px 12px;--text-caption:12px}body{font:12px Arial}[data-entity-picker-field]{min-width:0}main{display:flex;gap:8px;width:350px}input{width:100px;flex:none}</style><main><input aria-label="探す">${summary}</main></html>`)
    const clipped = () => page.locator('.fieldPlaceholder').evaluateAll(nodes=>nodes.filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>el.textContent))
    assert.deepEqual(await clipped(),[])
    await page.locator('[data-entity-picker-field]').evaluateAll(nodes=>nodes.forEach(el=>el.style.flexShrink='1'))
    assert.deepEqual(await clipped(),fields.map(([label])=>label))
    const source = read('../../src/components/shared/entity-select.tsx')
    assert.match(source,/style=\{width \? \{ width, maxWidth: '100%', flexShrink: 0 \}/)
  } finally { await browser.close() }
})

// 実画面の道具を測る。札の直置きと2段化を故障対照でも確かめる。
import { openPage } from './browser-env.mjs'
import { mockFetch } from './mock-local.mjs'
import { trackPendingApiRequests, waitForNavigationContent } from './navigation-content-ready.mjs'
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
async function listToolbarFixture(method, path) {
  const url = new URL(path, 'http://fixture')
  if (method === 'GET' && url.pathname === '/api/broadcast-message-assets') {
    const kind = url.searchParams.get('kind') || 'rich_message'
    return { status: 200, headers: {}, body: JSON.stringify({ success: true, data: [
      { id: 'sample-published', kind, lineAccountId: 'visual-qa-account', name: '見本 公開テンプレート', status: 'published', folderId: null, payload: { description: '見本 内容' }, updatedAt: '2026-09-29T12:00:00Z' },
      { id: 'sample-draft', kind, lineAccountId: 'visual-qa-account', name: '見本 下書きテンプレート', status: 'draft', folderId: 'sample-folder', payload: { description: '見本 内容' }, updatedAt: '2026-09-28T12:00:00Z' },
    ] }) }
  }
  if (method === 'GET' && url.pathname === '/api/broadcast-message-assets/folders') return { status: 200, headers: {}, body: JSON.stringify({ success: true, data: [{ id: 'sample-folder', name: '見本 フォルダ' }] }) }
  return mockFetch(method, path)
}
const compactListRoutes = [
  '/scenarios', '/reminders', '/auto-replies', '/templates', '/templates?tab=rich_message',
  '/templates?tab=card_message', '/templates?tab=research', '/templates?tab=rich_video',
  '/templates?tab=question', '/form-submissions', '/contents/vars', '/contents',
]
function inspectListTools() {
  const bars = [...document.querySelectorAll('[data-list-toolbar]')].filter(bar => bar.querySelector('input[type="search"]'))
  const bar = bars.at(-1)
  if (!bar) return { missing: true }
  const visible = element => { const r = element.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(element).visibility !== 'hidden' }
  const controls = [...bar.querySelectorAll('input[type="search"], button')].filter(visible)
    .map(element => { const r = element.getBoundingClientRect(); return { text: element.getAttribute('aria-label') || element.textContent, center: r.top + r.height / 2, right: r.right, left: r.left } })
  const rect = bar.getBoundingClientRect()
  const filterSegments = [...bar.querySelectorAll('[data-part="joined-segment"]')].filter(element => element.closest('[role="group"], [role="radiogroup"]')?.getAttribute('aria-label') !== '並べ方')
  return { controls, chips: bar.querySelectorAll('[data-part="filter-chip"]').length + filterSegments.length,
    oneRow: controls.length > 1 && Math.max(...controls.map(item => item.center)) - Math.min(...controls.map(item => item.center)) <= 4,
    fits: controls.every(item => item.left >= rect.left - 1 && item.right <= rect.right + 1),
  }
}
for (const width of [1440, 1152]) {
  test(`一覧の道具を1行に収め、札の直置き・2段化を検出する ${width}`, async () => {
    const browser = await connectGuardBrowser()
    const results = []
    const out = process.env.LIST_TOOLBAR_SHOTS
    const baseline = process.env.LIST_TOOLBAR_BASELINE === '1'
    if (out) mkdirSync(out, { recursive: true })
    try {
      for (const route of compactListRoutes) {
        const errors = []
        const page = await openPage(browser, { baseUrl: process.env.V8_GUARD_BASE ?? 'http://127.0.0.1:4310', route, width, stable: true, requireSuccess: true, apiFetch: listToolbarFixture, onPageError: error => errors.push(error.message) })
        const pending = trackPendingApiRequests(page)
        await waitForNavigationContent(page, pending)
        await page.locator('[data-list-toolbar] input[type="search"]').waitFor()
        const normal = await page.evaluate(inspectListTools)
        assert.equal(normal.missing, undefined, route)
        if (baseline) {
          const unchanged = ['/templates', '/templates?tab=rich_video', '/templates?tab=question'].includes(route)
          const passes = normal.chips === 0 && normal.oneRow && normal.fits
          assert.equal(passes, unchanged, `${route}: 変更前の9か所は検出し、共通化済み3タブは合格を保つ ${JSON.stringify(normal)}`)
          results.push({ route, width, ...normal, baselineExpectedPass: unchanged, passes })
          await page.close()
          continue
        }
        assert.equal(normal.chips, 0, `${route}: 絞り込み札を道具の段に直接置かない`)
        assert.equal(normal.oneRow, true, `${route}: 道具の段が折り返した ${JSON.stringify(normal)}`)
        assert.equal(normal.fits, true, `${route}: 道具がはみ出した`)
        assert.deepEqual(errors, [], route)
        if (out) await page.screenshot({ path: resolve(out, `${route.replace(/[^a-z0-9]/gi, '-')}-${width}.png`) })
        const bar = page.locator('[data-list-toolbar]').filter({ has: page.locator('input[type="search"]') }).last()
        // 実際の札と同じ印を持つボタンを混ぜると必ず検出する。
        await bar.evaluate(element => { const chip = document.createElement('button'); chip.setAttribute('data-part', 'filter-chip'); chip.setAttribute('data-toolbar-fault', ''); chip.textContent = '故障対照'; element.append(chip) })
        assert.ok((await page.evaluate(inspectListTools)).chips > 0, route)
        await bar.locator('[data-toolbar-fault]').evaluate(element => { element.style.position = 'relative'; element.style.top = '100px' })
        assert.equal((await page.evaluate(inspectListTools)).oneRow, false, `${route}: 2段の故障を見逃した`)
        await bar.locator('[data-toolbar-fault]').evaluate(element => element.remove())
        await expect.poll(() => page.evaluate(inspectListTools), { message: `${route}: 復元後` }).toEqual(normal)
        const trigger = bar.getByRole('button', { name: /^よく使う絞り込み/ })
        await trigger.click()
        const opened = await page.evaluate(inspectListTools)
        assert.equal(opened.oneRow, true, `${route}: メニューを開いても1行`)
        assert.equal(opened.fits, true, `${route}: メニューを開いても道具を収める`)
        const menu = page.getByRole('menu', { name: 'よく使う絞り込み', exact: true })
        await menu.waitFor()
        if (out) await page.screenshot({ path: resolve(out, `${route.replace(/[^a-z0-9]/gi, '-')}-${width}-menu.png`) })
        const labels = await menu.getByRole('menuitem').allTextContents()
        const longest = labels.map((label, index) => ({ label: label.trim(), index }))
          .filter(item => item.label !== 'すべて' && item.label !== 'すべて外す' && !item.label.startsWith('並び：'))
          .sort((a, b) => b.label.length - a.label.length)[0]
        assert.ok(longest, route)
        await menu.getByRole('menuitem').nth(longest.index).click()
        await page.waitForFunction(() => [...document.querySelectorAll('[data-list-toolbar] button')].some(button => button.getAttribute('aria-label')?.startsWith('よく使う絞り込み：')))
        await waitForNavigationContent(page, pending)
        const active = await page.evaluate(inspectListTools)
        assert.equal(active.oneRow, true, `${route}: 長い絞り込み名でも1行 ${JSON.stringify(active)}`)
        assert.equal(active.fits, true, `${route}: 適用中の道具がはみ出した`)
        const mark = await trigger.evaluate(element => {
          element.blur()
          const css = getComputedStyle(element)
          return { width: parseFloat(css.outlineWidth), style: css.outlineStyle, color: css.outlineColor }
        })
        assert.ok(mark.width >= 1 && mark.style !== 'none' && mark.color !== 'transparent', `${route}: 焦点を外しても適用中の印を残す ${JSON.stringify(mark)}`)
        active.mark = mark
        if (route === '/reminders') {
          const note = await page.evaluate(() => {
            const element = [...document.querySelectorAll('[data-template-region="toolbar"] p')].find(node => node.textContent?.includes('条件に一致したリマインダ'))
            if (!element) return null
            const region = element.closest('[data-template-region="toolbar"]')
            const toolbar = region.querySelector('[data-shared-part="list-toolbar"]')
            const rect = element.getBoundingClientRect(), frame = region.getBoundingClientRect(), tools = toolbar.getBoundingClientRect(), css = getComputedStyle(region)
            return { left: rect.left, right: rect.right, top: rect.top, innerLeft: frame.left + parseFloat(css.paddingLeft), innerRight: frame.right - parseFloat(css.paddingRight), toolsBottom: tools.bottom }
          })
          assert.ok(note, '条件に一致した件数の行を残す')
          assert.ok(note.left >= note.innerLeft - 1 && note.right <= note.innerRight + 1, `件数行を板の内側へ ${JSON.stringify(note)}`)
          assert.ok(note.top >= note.toolsBottom - 1, `件数行を道具の下へ ${JSON.stringify(note)}`)
          active.note = note
        }
        if (out) await page.screenshot({ path: resolve(out, `${route.replace(/[^a-z0-9]/gi, '-')}-${width}-active.png`) })
        await trigger.click()
        await page.getByRole('menuitem', { name: 'すべて外す', exact: true }).click()
        await waitForNavigationContent(page, pending)
        await page.waitForFunction(() => [...document.querySelectorAll('[data-list-toolbar] button')].some(button => (button.getAttribute('aria-label') || button.textContent?.trim()) === 'よく使う絞り込み'))
        await expect.poll(() => page.evaluate(inspectListTools), { message: `${route}: 条件を外して復元` }).toEqual(normal)
        results.push({ route, width, ...normal, active, faultDetected: true })
        await page.close()
      }
      if (out) writeFileSync(resolve(out, `measurements-${width}.json`), JSON.stringify(results, null, 2))
    } finally { await browser.close() }
  })
}

test('expanded optional controls keep their width while the readable search yields space', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage()
    await page.setContent(`<html data-theme="v8"><style>${read('../../src/app/globals.css')}\n${css('list-toolbar')}\n*{box-sizing:border-box}button{height:36px;flex:none}</style>
      <div class="slots" data-toolbar-layout="slots" data-toolbar-fit="single" style="width:1140px;--tpl-list-gap:8px;--tpl-toolbar-gap:8px"><div class="slotsRow" data-toolbar-row data-toolbar-tools>
        <div class="searchSlot" data-toolbar-search style="--list-search-width:220px;--list-search-content-min:178px"><input aria-label="探す" /></div>
        <button style="width:152px">期間</button><button style="width:168px">よく使う絞り込み</button><div style="width:231px;flex:none">表示</div>
        <span class="slotsEnd"><details class="optional" data-toolbar-optional data-toolbar-overflow-group open style="--toolbar-optional-width:372px"><summary>ほかの操作</summary><div data-toolbar-optional-content><button style="width:108px">件数</button><button style="width:170px">受信データを試す</button><button style="width:78px">印刷</button></div></details></span>
      </div></div></html>`)
    const band = page.locator('.slots')
    const fits = () => band.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && [...el.querySelectorAll('button')].every(button => button.getBoundingClientRect().right <= el.getBoundingClientRect().right + 1))
    assert.equal((await band.evaluate(toolbarContentFit)).fits, true, '検索の読みやすい最小幅と全操作は入る')
    assert.equal(await fits(), true, '操作群の中身をはみ出させず、検索だけが余地を譲る')
    assert.ok(await page.locator('[data-toolbar-search]').evaluate(el => el.getBoundingClientRect().width >= 178), '検索の読みやすい幅を保つ')
    await page.locator('.slotsEnd').evaluate(el => { el.style.flexShrink = '1' })
    assert.equal(await fits(), false, '操作群だけ縮める故障を検出する')
    await page.locator('.slotsEnd').evaluate(el => { el.style.removeProperty('flex-shrink') })
    assert.equal(await fits(), true, '共通の幅配分へ戻すと収まる')
  } finally { await browser.close() }
})

test('narrow listBody inside a wide v8-page folds folder rail into visible toolbar leading controls', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    const templateCss = read('../../src/components/templates/page-templates.module.css').replace(/:global\(([^)]+)\)/g, '$1').replaceAll('.toolbar', '.regionToolbar')
    await page.setContent(`<html data-theme="v8"><style>${read('../../src/app/globals.css')}\n${templateCss}\n${css('list-toolbar')}\n*{box-sizing:border-box}button,input{height:36px}</style>
      <div class="frame" style="width:1176px;margin:0">
        <div style="display:flex;width:1176px">
          <div class="listBody" style="width:796px">
            <div class="split">
              <aside class="folders">フォルダ列</aside>
              <div class="main">
                <div class="regionToolbar" data-template-region="toolbar">
                  <div class="slots" data-shared-part="list-toolbar" data-list-toolbar data-toolbar-layout="slots">
                    <span class="leading" data-toolbar-leading><button type="button">予約メニューを作る</button><button type="button">フォルダ：すべて</button></span>
                    <span class="rowBreak" data-toolbar-row-break aria-hidden="true"></span>
                    <div class="slotsRow" data-toolbar-layout="slots-row" data-toolbar-tools data-toolbar-row>
                      <span class="slotTool" data-toolbar-role="search"><input type="search" aria-label="メニュー名で探す" /></span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
          <aside style="width:380px;flex:none">見本</aside>
        </div>
      </div></html>`)
    const state = () => page.evaluate(() => {
      const folders = document.querySelector('.folders')
      const leading = document.querySelector('[data-toolbar-leading]')
      const search = document.querySelector('[data-toolbar-role="search"]')
      const lr = leading.getBoundingClientRect()
      const sr = search.getBoundingClientRect()
      return {
        foldersDisplay: getComputedStyle(folders).display,
        leadingDisplay: getComputedStyle(leading).display,
        leadingWidth: lr.width,
        sameRow: Math.abs(lr.top - sr.top) <= 2 && sr.left >= lr.right,
      }
    })
    const actual = await state()
    assert.equal(actual.foldersDisplay, 'none')
    assert.equal(actual.leadingDisplay, 'flex')
    assert.ok(actual.leadingWidth > 120)
    assert.equal(actual.sameRow, true)
  } finally { await browser.close() }
})

test('狭い板の2段で1段目が検索だけの時は検索欄を1段目いっぱいに伸ばし、広い1段・singleRow・先頭操作ありは保つ', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    const searchCss = css('search-field').replaceAll('.searchIcon', '.controlIcon').replaceAll('.search', '.controlSearch').replaceAll('.input', '.controlInput')
    await page.setContent(`<html data-theme="v8"><style>${read('../../src/app/globals.css')}\n${css('list-toolbar')}\n${searchCss}\n*{box-sizing:border-box}button{height:36px;flex:none}#host{container:v8-page/inline-size}</style>
      <div id="host" style="width:900px;padding:24px">
        <div id="slots-row-only" class="slotsRow" data-shared-part="list-toolbar" data-list-toolbar data-toolbar-layout="slots-row" data-toolbar-tools data-toolbar-row style="width:852px">
          <span class="rowBreak" data-toolbar-row-break aria-hidden="true"></span>
          <span class="slotTool" data-toolbar-role="search"><div class="searchSlot" data-toolbar-search><div class="controlSearch"><input type="search" class="controlInput" placeholder="ペットを探す" /></div></div></span>
          <span class="slotTool" data-toolbar-role="filter"><span class="slotsEnd" data-toolbar-trailing data-toolbar-end><button type="button" data-row2-probe style="width:168px">よく使う絞り込み</button><button type="button" style="width:152px">並び：気になる順</button><button type="button" style="width:104px">20件表示</button></span></span>
        </div>
        <div id="slots-frame" class="slots" data-shared-part="list-toolbar" data-list-toolbar data-toolbar-layout="slots" style="width:852px">
          <span class="rowBreak" data-toolbar-row-break aria-hidden="true"></span>
          <div class="slotsRow" data-toolbar-layout="slots-row" data-toolbar-tools data-toolbar-row>
            <span class="slotTool" data-toolbar-role="search"><div class="searchSlot" data-toolbar-search><div class="controlSearch"><input type="search" class="controlInput" placeholder="口コミを探す" /></div></div></span>
            <span class="slotTool" data-toolbar-role="filter"><button type="button" style="width:168px">よく使う絞り込み</button></span>
            <span class="slotTool" data-toolbar-role="count"><button type="button" data-row2-probe style="width:104px">20件表示</button></span>
          </div>
        </div>
        <div id="band-optional" class="toolbar" data-shared-part="list-toolbar" data-list-toolbar data-toolbar-layout="band" style="width:852px;padding:0">
          <div class="row1" data-toolbar-tools data-toolbar-row><div class="search" data-toolbar-search><div class="controlSearch"><input type="search" class="controlInput" placeholder="決めごとの名前で探す" /></div></div></div>
          <div class="row2" data-toolbar-row><div class="filters" data-toolbar-tools><span class="optional" data-toolbar-tool data-toolbar-optional><span data-toolbar-optional-content><button type="button" style="width:150px">きっかけ</button></span></span></div><div class="trailing" data-toolbar-tools data-toolbar-trailing data-toolbar-end><button type="button" data-row2-probe style="width:168px">よく使う絞り込み</button></div></div>
        </div>
        <div id="slots-leading" class="slots" data-shared-part="list-toolbar" data-list-toolbar data-toolbar-layout="slots" style="width:852px">
          <span class="leading" data-toolbar-leading><button type="button" style="width:140px">情報欄を作る</button><button type="button" style="width:151px">フォルダ：すべて</button></span>
          <span class="rowBreak" data-toolbar-row-break aria-hidden="true"></span>
          <div class="slotsRow" data-toolbar-layout="slots-row" data-toolbar-tools data-toolbar-row>
            <span class="slotTool" data-toolbar-role="search"><div class="searchSlot" data-toolbar-search><div class="controlSearch"><input type="search" class="controlInput" placeholder="項目名で探す" /></div></div></span>
            <span class="slotTool" data-toolbar-role="count"><button type="button" data-row2-probe style="width:104px">20件表示</button></span>
          </div>
        </div>
        <div id="slots-single" class="slots" data-shared-part="list-toolbar" data-list-toolbar data-toolbar-layout="slots" data-toolbar-single-row style="width:852px">
          <span class="rowBreak" data-toolbar-row-break aria-hidden="true"></span>
          <div class="slotsRow" data-toolbar-layout="slots-row" data-toolbar-tools data-toolbar-row>
            <span class="slotTool" data-toolbar-role="search"><div class="searchSlot" data-toolbar-search><div class="controlSearch"><input type="search" class="controlInput" placeholder="名前・メールで探す" /></div></div></span>
            <span class="slotTool" data-toolbar-role="count"><button type="button" data-row2-probe style="width:104px">20件表示</button></span>
          </div>
        </div>
      </div></html>`)
    const measure = () => page.evaluate(() => {
      const readBar = (id) => {
        const bar = document.getElementById(id)
        const box = bar.querySelector('.controlSearch')
        const button = bar.querySelector('[data-row2-probe]')
        const barRect = bar.getBoundingClientRect(), boxRect = box.getBoundingClientRect(), btnRect = button.getBoundingClientRect()
        return {
          barWidth: Math.round(barRect.width),
          searchWidth: Math.round(boxRect.width),
          twoRows: btnRect.top >= boxRect.bottom - 1,
        }
      }
      return {
        slotsRowOnly: readBar('slots-row-only'),
        slotsFrame: readBar('slots-frame'),
        bandOptional: readBar('band-optional'),
        slotsLeading: readBar('slots-leading'),
        slotsSingle: readBar('slots-single'),
      }
    })

    const narrow = await measure()
    assert.equal(narrow.slotsRowOnly.twoRows, true)
    assert.equal(narrow.slotsRowOnly.searchWidth, narrow.slotsRowOnly.barWidth)
    assert.equal(narrow.slotsFrame.twoRows, true)
    assert.equal(narrow.slotsFrame.searchWidth, narrow.slotsFrame.barWidth)
    assert.equal(narrow.bandOptional.twoRows, true)
    assert.equal(narrow.bandOptional.searchWidth, narrow.bandOptional.barWidth)
    assert.equal(narrow.slotsLeading.twoRows, true)
    assert.equal(narrow.slotsLeading.searchWidth, 240)
    assert.equal(narrow.slotsSingle.twoRows, false)
    assert.equal(narrow.slotsSingle.searchWidth, 240)

    // 広い板（1100px以上）では1段に戻り、検索欄は既定幅のまま広がらない。
    await page.locator('#host').evaluate(el => { el.style.width = '1188px' })
    const wide = await measure()
    assert.equal(wide.slotsRowOnly.twoRows, false)
    assert.equal(wide.slotsRowOnly.searchWidth, 240)
    assert.equal(wide.slotsFrame.twoRows, false)
    assert.equal(wide.slotsFrame.searchWidth, 240)
    assert.equal(wide.bandOptional.twoRows, false)
    assert.ok(wide.bandOptional.searchWidth <= 280)

    // 故障対照：狭い板の伸び指定を外して flex-grow:0 に戻すと 240px で止まることを検出する。
    await page.locator('#host').evaluate(el => { el.style.width = '900px' })
    await page.addStyleTag({ content: '.searchSlot, #band-optional .search { flex-grow: 0 !important; }' })
    const fault = await measure()
    assert.equal(fault.slotsRowOnly.searchWidth, 240)
    assert.equal(fault.slotsFrame.searchWidth, 240)
    assert.equal(fault.bandOptional.searchWidth, 240)
  } finally { await browser.close() }
})

function stripCssGlobals(source) {
  let out = ''
  for (let i = 0; i < source.length;) {
    if (source.startsWith(':global(', i)) {
      let depth = 1
      let j = i + 8
      while (j < source.length && depth > 0) {
        if (source[j] === '(') depth++
        else if (source[j] === ')') depth--
        j++
      }
      out += stripCssGlobals(source.slice(i + 8, j - 1))
      i = j
    } else {
      out += source[i++]
    }
  }
  return out
}

function measureToolbarToTableGap(selector) {
  const root = selector ? document.querySelector(selector) : document.querySelector('main') || document.body
  const bar = root?.querySelector('[data-shared-part="list-toolbar"], [data-template-region="toolbar"]')
  if (!bar) return { missing: 'toolbar' }
  const visible = el => {
    for (let p = el; p; p = p.parentElement) {
      const c = getComputedStyle(p)
      if (c.display === 'none' || c.visibility === 'hidden' || +c.opacity === 0 || p.hasAttribute('hidden') || p.hasAttribute('inert')) return false
    }
    const r = el.getBoundingClientRect()
    return r.width > 1 && r.height > 1
  }
  const controls = [...bar.querySelectorAll('input:not([type="hidden"]), button, a[href], select, [data-choice-field], [data-appearance], summary')].filter(el => {
    if (el.closest('[data-design-part="notice"], [role="status"], [role="alert"]')) return false
    if (el.parentElement?.closest('button, a[href], [data-choice-field], [data-appearance], summary')) return false
    return visible(el)
  })
  const controlsBottom = Math.max(...controls.map(el => (el.matches('input[type="search"]') && el.parentElement ? el.parentElement : el).getBoundingClientRect().bottom))
  const tables = [...root.querySelectorAll('[data-shared-part="list-table"], table')].filter(el => visible(el) && !bar.contains(el) && el.getBoundingClientRect().top >= controlsBottom - 4)
  tables.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)
  const table = tables[0]
  if (!table) return { missing: 'table' }
  const gap = Math.round(table.getBoundingClientRect().top - controlsBottom)
  return { gap, passes: gap >= 8 }
}

test('道具の段の下端と表の上端のすき間は決まりの間隔を保ち、0〜7pxは赤になる', async () => {
  const { mockFetch } = await import('./mock-local.mjs')
  const { openPage } = await import('./browser-env.mjs')
  const { trackPendingApiRequests, waitForNavigationContent } = await import('./navigation-content-ready.mjs')
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 1152, height: 900 } })
    const templateCss = stripCssGlobals(read('../../src/components/templates/page-templates.module.css'))
    const boardCss = stripCssGlobals(read('../../src/components/shared/reservation-board.module.css'))
    await page.setContent(`<html data-theme="v8"><style>
      ${read('../../src/app/globals.css')}
      ${css('list-toolbar')}
      ${templateCss}
      ${boardCss}
      *{box-sizing:border-box}
      .probeBtn{height:36px;padding:0 12px}
      .probeTable{height:80px;background:#fff;border-top:1px solid #ddd}
    </style>
    <main style="width:900px;container:v8-page / inline-size">
      <section id="runs-section" class="listTableSection" data-list-table-section>
        <div class="slots" data-shared-part="list-toolbar" data-toolbar-layout="slots">
          <div class="slotsRow" data-toolbar-tools>
            <div class="slotTool" data-toolbar-role="search"><div class="searchSlot"><input type="search" style="height:36px;width:100%" placeholder="友だちで探す"></div></div>
            <div class="slotTool"><button type="button" class="probeBtn">よく使う絞り込み</button></div>
          </div>
        </div>
        <div class="probeTable" data-shared-part="list-table"></div>
      </section>
      <section id="ledger-section" class="board" data-axis="list" data-reservation-board>
        <div class="slots" data-shared-part="list-toolbar" data-toolbar-layout="slots" data-toolbar-single-row>
          <div class="slotsRow" data-toolbar-tools>
            <div class="slotTool" data-toolbar-role="search"><div class="searchSlot"><input type="search" style="height:36px;width:100%" placeholder="名前で探す"></div></div>
            <div class="slotTool"><button type="button" class="probeBtn">ほかの操作</button></div>
          </div>
        </div>
        <div class="screen"><div class="probeTable" data-shared-part="list-table"></div></div>
      </section>
    </main></html>`)

    for (const selector of ['#runs-section', '#ledger-section']) {
      const clean = await page.evaluate(measureToolbarToTableGap, selector)
      assert.equal(clean.passes, true, `${selector} gap=${clean.gap}`)
      assert.equal(clean.gap, 14, `${selector} uses --tpl-toolbar-pad-block`)

      for (const badGap of [0, 1, 4, 7]) {
        const tag = await page.addStyleTag({ content: `${selector} > [data-shared-part="list-toolbar"] { padding-bottom: ${badGap}px !important; }` })
        const broken = await page.evaluate(measureToolbarToTableGap, selector)
        assert.equal(broken.gap, badGap)
        assert.equal(broken.passes, false, `${selector} ${badGap}px must fail`)
        await tag.evaluate(el => el.remove())
      }

      const boundaryTag = await page.addStyleTag({ content: `${selector} > [data-shared-part="list-toolbar"] { padding-bottom: 8px !important; }` })
      const atEight = await page.evaluate(measureToolbarToTableGap, selector)
      assert.equal(atEight.gap, 8)
      assert.equal(atEight.passes, true, `${selector} 8px passes`)
      await boundaryTag.evaluate(el => el.remove())
    }
    await page.close()

    if (process.env.V8_GUARD_BASE) {
      for (const route of ['/auto-replies/runs', '/friend-add-settings/runs', '/restaurant-test/reservations?view=list']) {
        for (const width of [1024, 1152, 1440]) {
          let pending
          const livePage = await openPage(browser, {
            baseUrl: process.env.V8_GUARD_BASE,
            route,
            width,
            stable: true,
            requireSuccess: true,
            apiFetch: mockFetch,
            onPageCreated: p => { pending = trackPendingApiRequests(p) },
          })
          try {
            await waitForNavigationContent(livePage, pending)
            const live = await livePage.evaluate(measureToolbarToTableGap, null)
            assert.equal(live.passes, true, `${width} ${route} gap=${live.gap}`)
            assert.equal(live.gap, 14, `${width} ${route} gap=${live.gap}`)
          } finally {
            await livePage.close()
          }
        }
      }
    }
  } finally { await browser.close() }
})
