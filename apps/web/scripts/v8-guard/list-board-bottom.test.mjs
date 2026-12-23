import { fileURLToPath } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { connectGuardBrowser } from './browser-session.mjs'
import { compileUiStyles } from './compile-ui-styles.mjs'

/*
 * 一覧の型の白い面と道具の段を、本物の型・共通部品・CSS で測る。
 * - 白い面（表の塊）の下端は、板の下端と同じ。下に板の地の帯を残さない。
 *   フォルダの列の有無、行が少ない・多い、0件、読み込み中で同じ。
 * - 友だちの道具（検索・タグ・絞り込み・よく使う絞り込み・並び・件数・…）は、
 *   1440 の板では1段。1152 の板では折り返してよいが、文字を切らない。
 */
const require = createRequire(import.meta.url), fromVitest = createRequire(require.resolve('vitest/package.json'))
const { build } = createRequire(fromVitest.resolve('vite'))('esbuild')
const webRoot = fileURLToPath(new URL('../..', import.meta.url)), sheets = []
/** :global(…) を外す。中の :not(…) などの入れ子の括弧も数えて閉じを探す。 */
function unwrapGlobal(css) {
  let out = '', at = 0
  for (let start = css.indexOf(':global(', at); start >= 0; start = css.indexOf(':global(', at)) {
    let depth = 1, end = start + 8
    for (; end < css.length && depth; end++) depth += css[end] === '(' ? 1 : css[end] === ')' ? -1 : 0
    out += css.slice(at, start) + css.slice(start + 8, end - 1)
    at = end
  }
  return out + css.slice(at)
}
const compiled = await build({
  stdin: { resolveDir: webRoot, loader: 'tsx', contents: `
import React from 'react';import {createRoot} from 'react-dom/client';
import { ListPage, ListPager } from './src/components/templates/list-page';
import { ListToolbarEnd, ListToolbarFrame, ListToolbarRow, ListToolbarSearchSlot, ListToolbarSort, FavoriteFiltersMenu } from './src/components/shared/list-toolbar';
import SearchField from './src/components/shared/search-field';
import Select from './src/components/shared/select';
import FilterChip from './src/components/shared/filter-chip';
import { FilterPopover } from './src/components/shared/filter-popover';
import PageSizeSelect from './src/components/shared/page-size-select';
import { RowMenu } from './src/components/shared/row-actions';
import { DataTable, TableHeadRow, Th, Tr, Td } from './src/components/shared/table';
import ListState from './src/components/shared/list-state';
import EmptyList from './src/components/shared/empty-list';
import FolderPanel from './src/components/shared/folder-panel';
import Pagination from './src/components/shared/pagination';
const noop=()=>{};
function Toolbar(){const extras=globalThis.fixture.extras;return <><ListToolbarFrame>
  <ListToolbarRow as="form" onSubmit={e=>e.preventDefault()}>
    <ListToolbarSearchSlot><SearchField aria-label="名前・LINE名・タグ・メモで探す" value="" onChange={noop} onClear={noop} placeholder="名前・LINE名・タグ・メモで探す"/></ListToolbarSearchSlot>
    <Select aria-label="タグで絞り込む" size="content" value="" valuePrefix="タグ" onChange={noop} options={[{value:'',label:'タグ：すべて'}]}/>
    <FilterPopover open={false} onClose={noop} label="絞り込み" trigger={<FilterChip selected={false} showCheck={false} aria-haspopup="dialog" aria-expanded={false} onChange={noop}>絞り込み</FilterChip>}><span/></FilterPopover>
  </ListToolbarRow>
  <ListToolbarRow>
    {extras?<span data-fixture-selected style={{fontSize:12,fontWeight:600,whiteSpace:'nowrap'}}>2 件選択中</span>:null}
    <ListToolbarEnd>
      <FavoriteFiltersMenu groups={[{id:'response',heading:'状態',items:[{id:'u',label:'未対応',selected:false,onSelect:noop}]}]}/>
      <PageSizeSelect label={null} options={[10,20,50]} value={20} onChange={noop}/>
      <ListToolbarSort aria-label="並び順" value="recent" onChange={noop} options={[{value:'recent',label:'友だち追加の新しい順'},{value:'oldest',label:'友だち追加の古い順'}]}/>
      <RowMenu appearance="box" label="一覧のほかの操作" items={[{id:'export',label:'表示中をCSVで書き出す',onSelect:noop}]}/>
    </ListToolbarEnd>
  </ListToolbarRow>
</ListToolbarFrame>
{extras?<div data-fixture-applied style={{display:'flex',gap:8,alignItems:'center'}}><span>行動スコア：10 点以上</span><button type="button" style={{marginLeft:'auto'}}>この条件を外す</button></div>:null}
{extras?<p data-fixture-failed className="text-caption">絞り込みの選択肢を読み込めませんでした。<button type="button">もう一度読み込む</button></p>:null}
</>}
function Table({rows}){return <DataTable aria-label="一覧"><thead><TableHeadRow><Th>名前</Th><Th>状態</Th></TableHeadRow></thead><tbody>{Array.from({length:rows},(_,i)=><Tr key={i}><Td>見本 {i+1}</Td><Td>有効</Td></Tr>)}</tbody></DataTable>}
function Fixture(){
  const {folders,state,rows}=globalThis.fixture;
  const body=state==='loading'?<ListState kind="loading"/>:state==='empty'?<EmptyList title="まだありません" description="作るとここに並びます"/>:<Table rows={rows}/>;
  const folderPanel=folders?<FolderPanel rows={[{id:'all',label:'すべて',count:rows},{id:'a',label:'見本のフォルダ',count:1}]} activeId="all" onSelect={noop}/>:undefined;
  return <main data-fixture-board style={{marginLeft:'auto',width:'calc(100vw - 206px)',boxSizing:'border-box',padding:'20px 24px 24px',borderRadius:16,overflow:'auto',height:'100vh',background:'var(--color-board-tint)'}}>
    <ListPage layout={folders?undefined:'friends'} tableInset={!folders} heightMode="content" skeleton title="一覧" toolbar={<Toolbar/>} folders={folderPanel}
      pagination={state==='ready'?<ListPager><Pagination page={1} pageCount={3} onPageChange={noop} summary={rows+'人中 1〜'+rows+'人'}/></ListPager>:undefined}>{body}</ListPage>
  </main>}
createRoot(document.getElementById('root')).render(<Fixture/>);` },
  banner: { js: 'var process={env:{NODE_ENV:"production"}};' },
  bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic', tsconfig: `${webRoot}/tsconfig.json`,
  define: { 'process.env.NODE_ENV': '"production"', 'process.env.NEXT_PUBLIC_API_URL': '"http://127.0.0.1:8788"' },
  plugins: [{ name: 'fixture', setup(b) {
    b.onResolve({ filter: /^next\/navigation$/ }, () => ({ path: 'navigation', namespace: 'fixture' }))
    b.onResolve({ filter: /^next\/link$/ }, () => ({ path: 'link', namespace: 'fixture' }))
    b.onLoad({ filter: /.*/, namespace: 'fixture' }, args => ({ contents: args.path === 'navigation' ? 'export const useRouter=()=>({push(){},replace(){},prefetch(){}});export const usePathname=()=>"/fixture";export const useSearchParams=()=>new URLSearchParams();' : 'import React from "react";export default function Link(p){return React.createElement("a",p)}', resolveDir: webRoot }))
    b.onLoad({ filter: /\.module\.css$/ }, args => {
      const prefix = `board_${sheets.length}_`, names = {}
      const css = readFileSync(args.path, 'utf8').replace(/\.([A-Za-z][\w-]*)/g, (_, name) => { names[name] = prefix + name; return `.${names[name]}` })
      sheets.push(unwrapGlobal(css))
      return { contents: `export default ${JSON.stringify(names)}`, loader: 'js' }
    })
    b.onLoad({ filter: /\.css$/ }, async args => {
      sheets.push(await compileUiStyles(args.path))
      return { contents: '', loader: 'js' }
    })
  } }],
})
const css = [await compileUiStyles(fileURLToPath(new URL('../../src/app/globals.css', import.meta.url)), ['sr-only']), ...sheets].join('\n')
const paint = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))

async function mount(page, width, height, fixture) {
  await page.setViewportSize({ width, height })
  const errors = []; page.on('pageerror', e => errors.push(String(e.message))); page.on('console', m => { if (m.type() === 'error') errors.push(m.text().slice(0, 300)) })
  await page.setContent(`<html data-theme="v8"><body style="margin:0"><style>${css}*,*::before,*::after{transition:none!important;animation:none!important}</style><div id="root"></div></body></html>`)
  await page.evaluate(value => { globalThis.fixture = value }, fixture)
  await page.addScriptTag({ content: compiled.outputFiles[0].text })
  await page.locator('[data-page-template="list"]').waitFor({ timeout: 8000 }).catch(async e => { throw new Error(`型が描かれない ${errors.join(' / ')} ${(await page.content()).length} ${(await page.locator('#root').innerHTML()).slice(0, 300)} ${e.message}`) })
  await page.evaluate(() => document.fonts.ready)
  await paint(page); await paint(page)
}

/** 白い面の下端・板の下端・フォルダの列の下端と、右下の角が板の角で丸く切れているか。 */
function bottomFacts() {
  const frame = document.querySelector('[data-page-template="list"]')
  const body = frame.querySelector('[data-template-region="body"]')
  const main = body.querySelector(':scope > :not([data-template-region="folders"]):not([hidden])')
  const folders = body.querySelector(':scope > [data-template-region="folders"]')
  const board = frame.closest('[data-fixture-board]')
  board.scrollTop = board.scrollHeight
  const r = e => e.getBoundingClientRect()
  return {
    white: getComputedStyle(main).backgroundColor === 'rgb(255, 255, 255)',
    band: Math.round((r(frame).bottom - r(main).bottom) * 10) / 10,
    foldersShown: Boolean(folders && r(folders).width > 0),
    foldersGap: folders && r(folders).width > 0 ? Math.round((r(frame).bottom - r(folders).bottom) * 10) / 10 : 0,
  }
}

/** 道具の段の数（押せる物の中心の高さでまとめる）と、文字が切れている部品。 */
function toolbarFacts() {
  const toolbar = document.querySelector('[data-shared-part="list-toolbar"][data-toolbar-layout]')
  const controls = [...toolbar.querySelectorAll('button, input')].filter(e => { const x = e.getBoundingClientRect(); return x.width > 0 && x.height > 20 })
  const rows = controls.map(e => { const x = e.getBoundingClientRect(); return (x.top + x.bottom) / 2 }).sort((a, b) => a - b)
    .reduce((list, c) => (list.length && c - list[list.length - 1] < 16 ? list : [...list, c]), []).length
  const clipped = [...toolbar.querySelectorAll('button, [data-select-value]')].filter(e => e.getBoundingClientRect().width > 0 && e.scrollWidth > e.clientWidth + 1).map(e => e.textContent.trim())
  const over = toolbar.scrollWidth - toolbar.clientWidth
  return { rows, clipped, over }
}

const CASES = [
  { name: 'フォルダなし・行が少ない', fixture: { folders: false, state: 'ready', rows: 3 } },
  { name: 'フォルダなし・行が多い', fixture: { folders: false, state: 'ready', rows: 30 } },
  { name: 'フォルダなし・0件', fixture: { folders: false, state: 'empty', rows: 0 } },
  { name: 'フォルダなし・読み込み中', fixture: { folders: false, state: 'loading', rows: 0 } },
  { name: 'フォルダあり・行が少ない', fixture: { folders: true, state: 'ready', rows: 3 } },
  { name: 'フォルダあり・行が多い', fixture: { folders: true, state: 'ready', rows: 30 } },
  { name: 'フォルダあり・0件', fixture: { folders: true, state: 'empty', rows: 0 } },
  { name: 'フォルダあり・読み込み中', fixture: { folders: true, state: 'loading', rows: 0 } },
]

test('一覧の白い面は板の下端まで届く（フォルダの列の有無・行数・0件・読み込み中・低い画面と高い画面）', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage()
    for (const { name, fixture } of CASES) for (const [width, height] of [[1440, 600], [1440, 1200], [1152, 900]]) {
      await mount(page, width, height, fixture)
      const facts = await page.evaluate(bottomFacts)
      // 板が広いときはフォルダの列を出したまま測る（狭い板では列を畳む決まり）。
      if (fixture.folders && width === 1440) assert.ok(facts.foldersShown, `フォルダの列が出ていない ${name} ${width}×${height}`)
      const label = `${name} ${width}×${height} ${JSON.stringify(facts)}`
      assert.ok(facts.white, `白い面になっていない ${label}`)
      assert.ok(Math.abs(facts.band) <= 0.5, `白い面の下に帯が残る ${label}`)
      assert.ok(Math.abs(facts.foldersGap) <= 0.5, `フォルダの列が板の下端まで届かない ${label}`)
    }
    // 故障の検出：型の下の余白を戻すと、フォルダの列の有無どちらも帯が出る。
    for (const folders of [false, true]) {
      await mount(page, 1440, 900, { folders, state: 'ready', rows: 3 })
      await page.addStyleTag({ content: '[data-page-template="list"]{padding-bottom:24px!important}' })
      await paint(page)
      assert.ok((await page.evaluate(bottomFacts)).band >= 20, `下の余白を戻した故障を検出する（フォルダ${folders ? 'あり' : 'なし'}）`)
    }
  } finally { await browser.close() }
})

test('友だちの道具は 1440 で1段、1152 では文字を切らずに折り返す', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage()
    await mount(page, 1440, 900, { folders: false, state: 'ready', rows: 3 })
    const wide = await page.evaluate(toolbarFacts)
    assert.equal(wide.rows, 1, `1440 で1段にならない ${JSON.stringify(wide)}`)
    assert.deepEqual(wide.clipped, [], `1440 で文字が切れる ${JSON.stringify(wide)}`)
    await mount(page, 1152, 900, { folders: false, state: 'ready', rows: 3 })
    const narrow = await page.evaluate(toolbarFacts)
    assert.deepEqual(narrow.clipped, [], `1152 で文字が切れる ${JSON.stringify(narrow)}`)
    assert.ok(narrow.over <= 0, `1152 で道具が右へはみ出す ${JSON.stringify(narrow)}`)
    // 故障の検出：友だちの型で段を縦に積む決まりを戻すと、1440 でも2段になる。
    await mount(page, 1440, 900, { folders: false, state: 'ready', rows: 3 })
    await page.addStyleTag({ content: '[data-template-layout="friends"] [data-shared-part="list-toolbar"]:not([data-toolbar-row]){display:flex!important;flex-direction:column!important;align-items:stretch!important;flex-wrap:nowrap!important}[data-template-layout="friends"] [data-list-toolbar]>[data-toolbar-row]{display:flex!important}' })
    await paint(page); await paint(page)
    assert.ok((await page.evaluate(toolbarFacts)).rows >= 2, '段を縦に積む決まりを戻した故障を検出する')
  } finally { await browser.close() }
})

test('窓を開く［絞り込み］は隣の選ぶ欄と同じ角、条件を切り替える札は丸いまま', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage()
    await mount(page, 1440, 900, { folders: false, state: 'ready', rows: 3 })
    const corners = () => page.evaluate(() => {
      const toolbar = document.querySelector('[data-shared-part="list-toolbar"][data-toolbar-layout]')
      const trigger = [...toolbar.querySelectorAll('[data-part="filter-chip"]')].find(e => e.getAttribute('aria-haspopup') === 'dialog')
      const select = toolbar.querySelector('[data-choice-field]')
      const chip = document.createElement('button'); chip.className = 'v6-filter-chip'; chip.setAttribute('aria-pressed', 'false'); chip.textContent = 'すべて'
      toolbar.after(chip)
      const radius = e => parseFloat(getComputedStyle(e).borderTopLeftRadius)
      const out = { trigger: radius(trigger), select: radius(select), chip: radius(chip), chipHeight: chip.getBoundingClientRect().height }
      chip.remove()
      return out
    })
    const fixed = await corners()
    assert.equal(fixed.trigger, fixed.select, `窓を開く札の角が選ぶ欄と違う ${JSON.stringify(fixed)}`)
    assert.ok(fixed.chip >= fixed.chipHeight / 2, `条件を切り替える札が丸くない ${JSON.stringify(fixed)}`)
    // 故障の検出：窓を開く札も丸く戻すと落ちる。
    await page.addStyleTag({ content: '[data-part="filter-chip"]{border-radius:999px!important}' })
    const broken = await corners()
    assert.notEqual(broken.trigger, broken.select, '窓を開く札を丸く戻した故障を検出する')
  } finally { await browser.close() }
})

test('道具の段の外の帯（絞り込み中・読めなかった知らせ）は全幅で1段ずつ並び、選択中の件数は隣の操作の真ん中', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage()
    const facts = () => page.evaluate(() => {
      const region = document.querySelector('[data-template-region="toolbar"]')
      const frame = region.querySelector(':scope > [data-shared-part="list-toolbar"]')
      const applied = region.querySelector('[data-fixture-applied]'), failed = region.querySelector('[data-fixture-failed]')
      const selected = region.querySelector('[data-fixture-selected]')
      const r = e => e.getBoundingClientRect()
      const inner = r(region).width - parseFloat(getComputedStyle(region).paddingLeft) - parseFloat(getComputedStyle(region).paddingRight)
      const neighbor = [...frame.querySelectorAll('button, [data-choice-field]')].map(r).filter(x => x.height > 20).sort((a, b) => Math.abs(a.top - r(selected).top) - Math.abs(b.top - r(selected).top))[0]
      const mid = x => (x.top + x.bottom) / 2
      return {
        inner: Math.round(inner), applied: Math.round(r(applied).width), failed: Math.round(r(failed).width),
        gapFrame: Math.round(r(applied).top - r(frame).bottom), gapFailed: Math.round(r(failed).top - r(applied).bottom),
        selectedOffset: Math.round(Math.abs(mid(r(selected)) - mid(neighbor))),
      }
    })
    for (const width of [1440, 1152]) {
      await mount(page, width, 900, { folders: false, state: 'ready', rows: 3, extras: true })
      const f = await facts()
      const label = `${width} ${JSON.stringify(f)}`
      assert.ok(Math.abs(f.applied - f.inner) <= 1 && Math.abs(f.failed - f.inner) <= 1, `帯が全幅にならない ${label}`)
      assert.ok(f.gapFrame >= 12 && f.gapFailed >= 12, `帯が道具の段や隣の帯にくっつく・重なる ${label}`)
      assert.ok(f.selectedOffset <= 2, `選択中の件数が隣の操作の真ん中からずれる ${label}`)
    }
    // 故障の検出：帯を全幅にする型の決まりを外すと縮んで横に並ぶ。
    await mount(page, 1440, 900, { folders: false, state: 'ready', rows: 3, extras: true })
    await page.addStyleTag({ content: '[data-template-region="toolbar"] > :is(div, p):not([data-shared-part]){flex:0 1 auto!important}' })
    await paint(page)
    const broken = await facts()
    assert.ok(broken.applied < broken.inner - 1, '帯を全幅にする決まりを外した故障を検出する')
  } finally { await browser.close() }
})
