import { fileURLToPath } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { connectGuardBrowser } from './browser-session.mjs'
import { compileUiStyles } from './compile-ui-styles.mjs'

/*
 * 一覧の左はし（四角・順・鍵）の見張り。どの一覧でも左はしが同じ幅・同じ位置に出ることを確かめる。
 * 本物の表の部品と左はしの共通部品を描き、名前の始まる位置を実際のブラウザで測る。
 * 四角だけの一覧は 外側24＋四角18＋間16＝58、順のある一覧は 58＋順40＋間16＝114。
 * 見出しと行で同じ位置・表の作り（ふつうの表・横に並べる行）・幅（1152・1440）によらず同じ位置にする。
 */
const require = createRequire(import.meta.url)
const fromVitest = createRequire(require.resolve('vitest/package.json'))
const { build } = createRequire(fromVitest.resolve('vite'))('esbuild')
const webRoot = fileURLToPath(new URL('../..', import.meta.url))
const sheets = []
const compiled = await build({
  stdin: { resolveDir: webRoot, loader: 'tsx', contents: `import React from 'react';import {createRoot}from'react-dom/client';
import {PageFrame}from'./src/components/templates/page-frame';
import {DataTable,TableHeadRow,Th,Td,Tr}from'./src/components/shared/table';
import {ListLeadCell,ListLeadCol,ListLeadTh}from'./src/components/shared/list-lead';
import {useListBulk}from'./src/components/shared/use-list-bulk';
import ToastHost from'./src/components/shared/toast';
const pick={label:'選ぶ',checked:false,resetKey:'all',onCheckedChange(){}};
const viewer={...pick,unavailableReason:'閲覧のみのため選べません'};
const rows=['来店アンケート','とても長い名前の一覧の行が入っても始まる位置は変わらない'];
function Grip(){return <button type="button" aria-label="並び替え" data-reorder-handle="">⠿</button>}
function Plain({ordered,readonly}){return <DataTable><colgroup><ListLeadCol ordered={ordered}/><col/><col style={{width:120}}/></colgroup>
 <thead><TableHeadRow><ListLeadTh ordered={ordered} selection={readonly?viewer:pick}/><Th>名前</Th><Th>状態</Th></TableHeadRow></thead>
 <tbody>{rows.map((name,i)=><Tr key={name}><ListLeadCell ordered={ordered} selection={readonly?viewer:pick} order={ordered?(i===1?{kind:'locked',reason:'動かせません'}:{kind:'handle',handle:readonly?null:<Grip/>,number:i+1}):null}/><Td><span data-name="">{name}</span></Td><Td>有効</Td></Tr>)}</tbody></DataTable>}
function Columns({ordered}){return <DataTable columnLayout={{headHeight:'40px',rowHeight:'52px',gap:'16px',padding:'0 24px'}}>
 <thead><TableHeadRow data-table-layout="columns"><ListLeadTh ordered={ordered} selection={pick}/><Th grow>名前</Th><Th>状態</Th></TableHeadRow></thead>
 <tbody>{rows.map((name,i)=><Tr key={name} data-table-layout="columns"><ListLeadCell ordered={ordered} selection={pick} order={ordered?{kind:'handle',handle:<Grip/>,number:i+1}:null}/><Td grow><span data-name="">{name}</span></Td><Td>有効</Td></Tr>)}</tbody></DataTable>}
/* 窓を開いた後に行が消える（独立レビュー R1）。消えた行へは送らず、減った内容で確かめ直してもらう。 */
function Vanish(){const [items,setItems]=React.useState([{id:'a',name:'来店アンケート'},{id:'b',name:'資料請求'}]);
 const bulk=useListBulk({items,getId:r=>r.id,getName:r=>r.name,noun:'フォーム',accountId:'acc',resetKey:'all',canEdit:true,onChanged(){},
  actions:[{key:'stop',button:'停止',label:'停止する',run:async r=>{globalThis.sent=[...(globalThis.sent||[]),r.id]}}]});
 return <><DataTable><thead><TableHeadRow><ListLeadTh selection={bulk.pageSelection}/><Th>名前</Th></TableHeadRow></thead>
  <tbody>{items.map(r=><Tr key={r.id}><ListLeadCell selection={bulk.rowSelection(r)}/><Td><span data-name="">{r.name}</span></Td></Tr>)}</tbody></DataTable>
  <button type="button" data-vanish="" onClick={()=>setItems(v=>v.filter(r=>r.id!=='b'))}>消す</button>{bulk.bar}{bulk.dialog}<ToastHost/></>}
function Fixture(){const k=globalThis.kind;if(k==='vanish')return <PageFrame kind="list" standalone><Vanish/></PageFrame>;return <PageFrame kind="list" standalone><div style={{padding:24}}>{k.startsWith('columns')?<Columns ordered={k.endsWith('ordered')}/>:<Plain ordered={k.includes('ordered')} readonly={k.includes('viewer')}/>}</div></PageFrame>}
createRoot(document.getElementById('root')).render(<Fixture/>);` },
  bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic',
  tsconfig: `${webRoot}/tsconfig.json`, define: { 'process.env': '{}', 'process.env.NODE_ENV': '"production"', 'process.env.NEXT_PUBLIC_API_URL': '"http://127.0.0.1:8788"' },
  plugins: [{ name: 'fixture', setup(b) {
    b.onResolve({ filter: /^next\/navigation$/ }, () => ({ path: 'navigation', namespace: 'fixture' }))
    b.onResolve({ filter: /^next\/link$/ }, () => ({ path: 'link', namespace: 'fixture' }))
    b.onLoad({ filter: /.*/, namespace: 'fixture' }, args => ({ contents: args.path === 'navigation'
      ? 'export const useRouter=()=>({push(){},replace(){},prefetch(){}});export const usePathname=()=>"/fixture";export const useSearchParams=()=>new URLSearchParams();'
      : 'import React from "react";export default function Link(p){return React.createElement("a",p)}', resolveDir: webRoot }))
    b.onLoad({ filter: /\.module\.css$/ }, args => {
      const prefix = `fixture_${sheets.length}_`
      const names = {}
      const css = readFileSync(args.path, 'utf8').replace(/\.([A-Za-z][\w-]*)/g, (_, name) => {
        names[name] = prefix + name
        return `.${names[name]}`
      })
      sheets.push(css.replace(/:global\(([^()]+)\)/g, '$1'))
      return { contents: `export default ${JSON.stringify(names)}`, loader: 'js' }
    })
    b.onLoad({ filter: /\.css$/ }, async args => {
      sheets.push(await compileUiStyles(args.path))
      return { contents: '', loader: 'js' }
    })
  } }],
})
const css = [await compileUiStyles(fileURLToPath(new URL('../../src/app/globals.css', import.meta.url))), ...sheets].join('\n')

const CASES = [
  { kind: 'plain', start: 58 },
  { kind: 'plain-viewer', start: 58 },
  { kind: 'plain-ordered', start: 114 },
  { kind: 'plain-ordered-viewer', start: 114 },
  { kind: 'columns', start: 58 },
  { kind: 'columns-ordered', start: 114 },
]

for (const { kind, start } of CASES) test(`${kind}: 四角は外側24、名前の見出しと行は ${start}px から始まり、行の線は端から端まで（1152・1440）`, async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage({ reducedMotion: 'reduce' })
    for (const width of [1152, 1440]) {
      await page.setViewportSize({ width, height: 900 })
      await page.setContent(`<html data-theme="v8"><style>${css}body{margin:0}#root{margin-left:200px}</style><div id="root"></div></html>`)
      await page.evaluate(value => { globalThis.kind = value }, kind)
      await page.addScriptTag({ content: compiled.outputFiles[0].text })
      await page.locator('tbody [data-name]').first().waitFor()
      const measured = await page.evaluate(() => {
        const frame = document.querySelector("[data-shared-part='list-table']")
        const left = frame.getBoundingClientRect().left
        const textLeft = element => { const range = document.createRange(); range.selectNodeContents(element); return Math.round(range.getBoundingClientRect().left - left) }
        const headLead = frame.querySelector('thead [data-list-lead]')
        return {
          head: textLeft(headLead.nextElementSibling),
          rows: [...frame.querySelectorAll('tbody [data-name]')].map(textLeft),
          checks: [...frame.querySelectorAll('[data-list-lead-check]')].map(element => Math.round(element.getBoundingClientRect().left - left)),
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          /* 行の下の線：行が描くか、各ますが描く。左端から右端まで切れずに続くか。 */
          lines: [...frame.querySelectorAll('tbody tr')].map(row => {
            const table = row.closest('table').getBoundingClientRect()
            const drawn = element => { const style = getComputedStyle(element); return /inset/.test(style.boxShadow) || (parseFloat(style.borderBottomWidth) > 0 && style.borderBottomStyle !== 'none') }
            const span = drawn(row) ? [row] : [...row.children].filter(drawn)
            const gaps = drawn(row) ? 0 : row.children.length - span.length
            return { start: Math.round(span[0].getBoundingClientRect().left - table.left), end: Math.round(table.right - span.at(-1).getBoundingClientRect().right), gaps }
          }),
        }
      })
      assert.deepEqual(measured.lines, measured.lines.map(() => ({ start: 0, end: 0, gaps: 0 })), `${width}: 行の線は左端から右端まで`)
      assert.deepEqual(measured.checks, measured.checks.map(() => 24), `${width}: 四角は外側24から`)
      assert.equal(measured.head, start, `${width}: 見出しの名前`)
      assert.deepEqual(measured.rows, measured.rows.map(() => start), `${width}: 行の名前`)
      assert.equal(measured.overflow, 0, `${width}: 右へはみ出さない`)
    }
    await page.close()
  } finally { await browser.close() }
})

test('閲覧のみの四角は灰色で押せず、動かせない行は鍵と理由を持つ', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage({ reducedMotion: 'reduce', viewport: { width: 1440, height: 900 } })
    await page.setContent(`<html data-theme="v8"><style>${css}body{margin:0}</style><div id="root"></div></html>`)
    await page.evaluate(() => { globalThis.kind = 'plain-ordered-viewer' })
    await page.addScriptTag({ content: compiled.outputFiles[0].text })
    await page.locator('tbody [data-name]').first().waitFor()
    const boxes = page.locator('[data-list-lead-check] input[type=checkbox]')
    for (const box of await boxes.all()) {
      await box.click({ force: true })
      assert.equal(await box.isChecked(), false, '閲覧のみの四角は入らない')
    }
    const lock = page.locator('[data-list-lead-lock]')
    assert.equal(await lock.count(), 1)
    assert.equal(await lock.getAttribute('aria-label'), '動かせません：動かせません')
    assert.equal(await page.locator('[data-list-lead-number]').count(), 1, '鍵の行は番号を出さない')
  } finally { await browser.close() }
})

test('窓を開いた後に行が消えたら、消えた行へは送らず、減った内容で確かめ直してから送る', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage({ reducedMotion: 'reduce', viewport: { width: 1440, height: 900 } })
    await page.setContent(`<html data-theme="v8"><style>${css}body{margin:0}</style><div id="root"></div></html>`)
    await page.evaluate(() => { globalThis.kind = 'vanish'; globalThis.sent = [] })
    await page.addScriptTag({ content: compiled.outputFiles[0].text })
    await page.getByRole('checkbox', { name: '来店アンケートを選ぶ' }).check()
    await page.getByRole('checkbox', { name: '資料請求を選ぶ' }).check()
    await page.locator('[aria-label="選択中のまとめ操作"]').getByRole('button', { name: '停止' }).click()
    await page.getByRole('button', { name: '2件を停止する' }).waitFor()
    await page.evaluate(() => document.querySelector('[data-vanish]').click())
    await page.getByRole('button', { name: '2件を停止する' }).click()
    await page.getByText('一覧が変わりました。今の内容を確かめてから、もう一度押してください。').waitFor()
    assert.deepEqual(await page.evaluate(() => globalThis.sent), [], '消えた行を含むまま送らない')
    await page.getByRole('button', { name: '1件を停止する' }).click()
    await page.waitForFunction(() => globalThis.sent.length > 0)
    assert.deepEqual(await page.evaluate(() => globalThis.sent), ['a'], '見えている行だけ送る')
  } finally { await browser.close() }
})
