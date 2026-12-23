import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { connectGuardBrowser } from './browser-session.mjs'
import { fitListColumns } from '../../src/components/shared/list-column-sizing.mjs'
import './table-measurement-browser-cases.mjs'

const require = createRequire(new URL('../../package.json', import.meta.url))
const requireFromVitest = createRequire(require.resolve('vitest/package.json'))
const { build } = createRequire(requireFromVitest.resolve('vite'))('esbuild')
const read = path => readFileSync(new URL(path, import.meta.url), 'utf8')
const css = name => read(`../../src/components/shared/${name}.module.css`).replace(/:global\(([^)]+)\)/g, '$1')

test('control columns fit complete badges and actions without changing ordinary column budgets', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage()
    for (const width of [1152, 1440, 1920]) for (const flex of [false, true]) {
      await page.setViewportSize({ width, height: 900 })
      const badge = '<span class="badge" data-design-node="xRvDB"><span class="label">返していない</span></span>'
      const row = pending => `<tr ${flex ? 'data-table-layout="columns"' : ''}><td data-cell-grow>名前</td><td>補足</td><td>${pending ? `<span class="actions">${badge}<span class="grow"></span><button>却下</button><button>✓ 承認</button><button data-row-menu>…</button></span>` : badge}</td></tr>`
      await page.setContent(`<html data-theme="v8"><style>${read('../../src/app/globals.css')}${css('data-table')}
        *{box-sizing:border-box}.frame{width:calc(100vw - 340px)}table{width:100%;table-layout:fixed}th,td{padding:0 8px;font:12px sans-serif}th:nth-child(2),td:nth-child(2){width:180px}th:last-child,td:last-child{width:80px}.badge{display:inline-flex;gap:8px;padding:2px 8px;max-width:100%;flex-shrink:0}.badge::before{content:'';width:6px;height:6px;flex:none}.label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.actions{display:flex;gap:8px;align-items:center}.grow{flex:1}button{flex:none;white-space:nowrap}
        ${flex ? 'table,thead,tbody{display:block}tr{display:flex}th,td{flex:none}th:first-child,td:first-child{flex:1 1 0;min-width:0}' : ''}</style>
        <div class="frame" data-column-sizing="controls"><table class="table"><thead><tr ${flex ? 'data-table-layout="columns"' : ''}><th>名前</th><th>補足</th><th>状態・操作</th></tr></thead><tbody>${row(true)}${row(false)}</tbody></table></div></html>`)
      const check = () => page.locator('.frame').evaluate(frame => {
        const rows = [...frame.querySelectorAll('tr')]
        const widths = rows.map(row => [...row.children].map(cell => cell.getBoundingClientRect().width))
        const clipped = [...frame.querySelectorAll('.label')].filter(el => el.scrollWidth > el.clientWidth).length
        const spill = [...frame.querySelectorAll('tbody td:last-child button')].filter(el => {
          const rect = el.getBoundingClientRect(), cell = el.closest('td'), c = cell.getBoundingClientRect()
          return rect.right > c.right - parseFloat(getComputedStyle(cell).paddingRight) + 1
        }).length
        const labels = [...frame.querySelectorAll('.label')].map(el => ({ width: el.clientWidth, scroll: el.scrollWidth, text: el.textContent }))
        return { widths, clipped, spill, labels, overflow: document.documentElement.scrollWidth - innerWidth }
      })
      assert.ok((await check()).clipped > 0 || (await check()).spill > 0, 'old fixed column must expose the cut')
      await page.locator('.frame').evaluate(fitListColumns)
      const good = await check()
      assert.equal(good.clipped, 0, JSON.stringify({ width, flex, good }))
      assert.equal(good.spill, 0, JSON.stringify({ width, flex, good }))
      assert.equal(good.overflow, 0)
      assert.equal(good.widths[0][1], 180, 'ordinary text keeps its previous truncation budget')
      assert.deepEqual(good.widths[0], good.widths[1], 'head and body use the same column allocation')
      for (let i = 0; i < 5; i++) await page.locator('.frame').evaluate(fitListColumns)
      assert.deepEqual(await check(), good, 'empty flexible spacers cannot grow the column on each measurement')
      await page.locator('.frame').evaluate(frame => {
        frame.removeAttribute('data-column-sizing')
        for (const cell of frame.querySelectorAll('th,td')) {
          cell.removeAttribute('data-content-name-column'); cell.removeAttribute('data-content-support-column')
        }
      })
      assert.ok((await check()).clipped > 0 || (await check()).spill > 0, 'removing the shared allocation must fail again')
    }
  } finally { await browser.close() }
})

// 本物の部品で測る。Checkboxの透明なinputだけを見ず、四角と祖先の可視性を確かめる。
async function selectionFixture() {
  const { compileUiStyles } = await import('./compile-ui-styles.mjs')
  const root = fileURLToPath(new URL('../..', import.meta.url)), sheets = []
  const compiled = await build({
    stdin: { resolveDir: root, loader: 'tsx', contents: `
import React,{useState} from 'react';import {createRoot} from 'react-dom/client';
import {DataTable,TableHeadRow,Th,Tr,Td} from './src/components/shared/table';
import Checkbox,{UnavailableSelection} from './src/components/shared/checkbox';
function Fixture(){const density=window.selectionDensity;const[selected,setSelected]=useState([]);return <main data-page-template="list"><div data-list-skeleton="templates">
<DataTable density={density} aria-label="選べる一覧"><thead><TableHeadRow data-table-layout={density ? 'columns' : undefined}><Th><Checkbox aria-label="このページをすべて選ぶ" checked={selected.length===2} indeterminate={selected.length===1} onCheckedChange={on=>setSelected(on?[1,2]:[])}/></Th><Th>名前</Th></TableHeadRow></thead><tbody>{[1,2].map(id=><Tr key={id} data-table-layout={density ? 'columns' : undefined}><Td><Checkbox aria-label={'行'+id} checked={selected.includes(id)} onCheckedChange={on=>setSelected(old=>on?[...old,id]:old.filter(v=>v!==id))}/></Td><Td>項目{id}</Td></Tr>)}</tbody></DataTable>
<DataTable aria-label="閲覧のみの一覧"><thead><TableHeadRow><Th><UnavailableSelection label="閲覧のみの全選択"/></Th><Th>名前</Th></TableHeadRow></thead><tbody><Tr><Td><UnavailableSelection label="閲覧のみの行"/></Td><Td>項目</Td></Tr></tbody></DataTable>
<DataTable aria-label="理由付きで選べない一覧"><thead><TableHeadRow><Th><UnavailableSelection label="権限で選べない全選択" reason="管理者だけが選べます"/></Th><Th>名前</Th></TableHeadRow></thead><tbody><Tr><Td><UnavailableSelection label="権限で選べない行" reason="管理者だけが選べます"/></Td><Td>項目</Td></Tr></tbody></DataTable>
</div></main>}createRoot(document.getElementById('root')).render(<Fixture/>);` },
    bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic',
    tsconfig: `${root}/tsconfig.json`, define: { 'process.env': '{}', 'process.env.NODE_ENV': '"production"' },
    plugins: [{ name: 'selection-fixture', setup(b) {
      b.onResolve({ filter: /^next\/navigation$/ }, () => ({ path: 'navigation', namespace: 'fixture' }))
      b.onResolve({ filter: /^next\/link$|^@\/components\/shared\/list-navigation$/ }, () => ({ path: 'link', namespace: 'fixture' }))
      b.onLoad({ filter: /.*/, namespace: 'fixture' }, args => ({ contents: args.path === 'navigation'
        ? 'export const useRouter=()=>({push(){},replace(){},prefetch(){}});export const usePathname=()=>"/fixture";export const useSearchParams=()=>new URLSearchParams();'
        : 'import React from "react";export default function Link(p){return React.createElement("a",p)}', resolveDir: root }))
      b.onLoad({ filter: /\.module\.css$/ }, args => {
        const prefix = `selection_${sheets.length}_`, names = {}
        const css = readFileSync(args.path, 'utf8').replace(/\.([A-Za-z][\w-]*)/g, (_, name) => { names[name] = prefix + name; return `.${names[name]}` })
        sheets.push(css.replaceAll(':global(', ':is('))
        return { contents: `export default ${JSON.stringify(names)}`, loader: 'js' }
      })
      b.onLoad({ filter: /\.css$/ }, ({ path }) => { sheets.push(readFileSync(path, 'utf8')); return { contents: '', loader: 'js' } })
    } }],
  })
  return { js: compiled.outputFiles[0].text, css: [await compileUiStyles(`${root}/src/app/globals.css`), ...sheets].join('\n') }
}

const visibleSelection = field => field.evaluate(input => {
  const box = input.nextElementSibling, rect = box.getBoundingClientRect()
  let opacity = 1, visible = rect.width > 0 && rect.height > 0
  for (let node = box; node; node = node.parentElement) {
    const style = getComputedStyle(node)
    opacity *= Number(style.opacity)
    visible &&= style.visibility !== 'hidden' && style.display !== 'none'
  }
  return { visible: visible && opacity === 1, opacity, x: rect.x }
})

test('一覧の全選択は未選択・非ホバー時から見え、焦点・一部選択・閲覧のみの扱いを保つ', async () => {
  const fixture = await selectionFixture(), browser = await connectGuardBrowser()
  try {
    for (const width of [1152, 1440]) for (const density of [undefined, 'reviews']) {
      const page = await browser.newPage({ viewport: { width, height: 900 } })
      try {
        await page.setContent(`<html><style>${fixture.css}main{padding:24px}</style><div id="root"></div></html>`)
        await page.evaluate(value => { window.selectionDensity = value }, density)
        await page.addScriptTag({ content: fixture.js })
        const all = page.getByRole('checkbox', { name: 'このページをすべて選ぶ', exact: true })
        await all.waitFor()
        await page.mouse.move(0, 0)
        assert.equal(await all.evaluate(e => e.checked), false)
        assert.equal(await all.evaluate(e => e.closest('tr').matches(':hover,:focus-within')), false)
        assert.equal((await visibleSelection(all)).visible, true, `通常時 ${width}`)
        const row = page.getByRole('checkbox', { name: '行1', exact: true })
        assert.equal((await visibleSelection(all)).x, (await visibleSelection(row)).x)
        await row.check()
        assert.equal(await all.evaluate(e => e.indeterminate), true)
        await page.mouse.move(0, 0)
        assert.equal((await visibleSelection(all)).visible, true)
        await all.hover()
        assert.equal((await visibleSelection(all)).visible, true)
        await page.keyboard.press('Tab')
        await all.focus()
        await page.keyboard.press('Space')
        assert.equal(await all.evaluate(e => e.checked && !e.indeterminate), true)
        assert.equal(await page.getByRole('checkbox', { name: /^行/ }).evaluateAll(es => es.every(e => e.checked)), true)
        assert.equal(await page.getByRole('table', { name: '閲覧のみの一覧' }).getByRole('checkbox').count(), 0)
        const denied = page.getByRole('checkbox', { name: '権限で選べない全選択', exact: true })
        assert.equal(await denied.isDisabled(), true)
        assert.ok((await visibleSelection(denied)).opacity > 0, '理由付きの押せない四角も隠さない')
      } finally { await page.close() }
    }
  } finally { await browser.close() }
})
