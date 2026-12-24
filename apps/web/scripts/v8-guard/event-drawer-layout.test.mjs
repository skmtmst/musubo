// イベント一覧の右の欄（DetailPanel ＋ EventDrawerBody）を実ブラウザで開き、状態ごとの組み立てと崩れを見張る。
// 下書き・公開中・承認あり・満席・終了・画像なし × 1152・1440。欄の横はみ出し0、頭の名前の表示は1回だけ、
// 内容の行の項目名と中身が重ならない、下のボタンは状態に合う並び。EVENT_DRAWER_OUT を付けると写真を書き出す。
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { connectGuardBrowser } from './browser-session.mjs'
import { compileUiStyles } from './compile-ui-styles.mjs'

const require = createRequire(import.meta.url), fromVitest = createRequire(require.resolve('vitest/package.json'))
const { build } = createRequire(fromVitest.resolve('vite'))('esbuild')
const webRoot = fileURLToPath(new URL('../..', import.meta.url)), sheets = []
const compiled = await build({
  stdin: { resolveDir: webRoot, loader: 'tsx', contents: `
import React from 'react';import {createRoot} from 'react-dom/client';
import DetailPanel from './src/components/shared/detail-panel';
import Button from './src/components/shared/button';
import StatusBadge from './src/components/shared/status-badge';
import {EventDrawerBody,eventDrawerActions} from './src/v8/events/event-drawer';
import {eventRowState} from './src/v8/events/attention';
const LABEL={draft:'下書き',paused:'停止中',cancelled:'中止',ended:'終了',full:'満席',open:'公開中'};
function Fixture(){const f=globalThis.fixture,state=eventRowState(f.item);
 return <main style={{padding:24}}><DetailPanel open title={f.item.name} onClose={()=>{}} hasPrev hasNext onPrev={()=>{}} onNext={()=>{}}
  status={<StatusBadge tone={state==='open'?'success':state==='full'?'danger':'neutral'}>{LABEL[state]}</StatusBadge>}
  actions={eventDrawerActions(state,{edit:<Button variant={state==='draft'||state==='paused'?'primary':'secondary'} href='/events/edit?id=ev'>{state==='draft'?'続きを書く':'中身を見る'}</Button>,applicants:<Button variant={state==='paused'?'secondary':'primary'}>申込者を見る</Button>,menuItems:[{id:'preview',label:'プレビュー',onSelect(){}},{id:'delete',label:'削除する',tone:'danger',onSelect(){}}]})}>
  <EventDrawerBody item={f.item} slots={f.slotsFailed?[]:f.slots} slotsFailed={f.slotsFailed} onRetrySlots={()=>{}}/></DetailPanel></main>}
createRoot(document.getElementById('root')).render(<Fixture/>);` },
  bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic', tsconfig: `${webRoot}/tsconfig.json`,
  define: { 'process.env.NODE_ENV': '"production"', 'process.env.NEXT_PUBLIC_API_URL': '"http://127.0.0.1:8788"' },
  banner: { js: 'var process={env:{NODE_ENV:"production",NEXT_PUBLIC_API_URL:"http://127.0.0.1:8788"}};if(!crypto.randomUUID){let n=0;crypto.randomUUID=()=>"00000000-0000-4000-8000-"+String(++n).padStart(12,"0")}' },
  plugins: [{ name: 'fixture', setup(b) {
    b.onResolve({ filter: /^next\/navigation$/ }, () => ({ path: 'navigation', namespace: 'fixture' }))
    b.onResolve({ filter: /^next\/link$/ }, () => ({ path: 'link', namespace: 'fixture' }))
    b.onLoad({ filter: /.*/, namespace: 'fixture' }, args => ({ contents: args.path === 'navigation' ? 'export const useRouter=()=>({push(){},replace(){},prefetch(){},back(){}});export const usePathname=()=>"/events";export const useSearchParams=()=>new URLSearchParams();' : 'import React from "react";export default function Link(p){return React.createElement("a",p)}', resolveDir: webRoot }))
    b.onLoad({ filter: /\.module\.css$/ }, args => {
      const prefix = `drawer_${sheets.length}_`, names = {}
      const css = readFileSync(args.path, 'utf8').replace(/\.([A-Za-z][\w-]*)/g, (_, name) => { names[name] = prefix + name; return `.${names[name]}` })
      sheets.push(css.replace(/:global\(([^()]+)\)/g, '$1'))
      return { contents: `export default ${JSON.stringify(names)}`, loader: 'js' }
    })
    b.onLoad({ filter: /\.css$/ }, async args => { sheets.push(await compileUiStyles(args.path)); return { contents: '', loader: 'js' } })
  } }],
})
const css = [await compileUiStyles(fileURLToPath(new URL('../../src/app/globals.css', import.meta.url)), ['sr-only', 'whitespace-nowrap']), ...sheets].join('\n')

const day = (offset, hm) => { const d = new Date(Date.now() + offset * 86_400_000); return new Date(`${d.toISOString().slice(0, 10)}T${hm}:00+09:00`).toISOString() }
const IMAGE = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><defs><linearGradient id="g"><stop offset="0" stop-color="#4a3424"/><stop offset="1" stop-color="#d9a86a"/></linearGradient></defs><rect width="640" height="360" fill="url(#g)"/></svg>')}`
const base = {
  id: 'ev', name: '2026大忘年会', venue_name: 'THE SHED Bistro&Bar', venue_url: null, image_url: IMAGE, description: null, description_centered: 0,
  max_bookings_per_friend: null, requires_approval: 0, approval_deadline_hours: 24, cancel_deadline_hours_before: 24, reminder_day_before_enabled: 1, reminder_hours_before: 2,
  is_published: 1, lifecycle_status: 'published', sort_order: 0, created_at: '2026-12-01', updated_at: '2026-12-01', version: 1,
  next_slot_starts_at: day(7, '18:00'), latest_past_slot_starts_at: null, total_capacity: 20, total_active: 14, pending_count: 0, visible_tag_id: null, visible_tag_name: null,
}
const slots = [[7], [14], [21]].map(([d]) => ({ id: `s${d}`, event_id: 'ev', starts_at: day(d, '18:00'), ends_at: day(d, '21:00'), capacity: 20, is_active: 1, sort_order: 0 }))
const CASES = {
  draft: [{ ...base, lifecycle_status: 'draft', is_published: 0, total_capacity: null, total_active: 0, image_url: null }, '続きを書く'],
  open: [base, '申込者を見る'],
  approval: [{ ...base, requires_approval: 1, pending_count: 2, visible_tag_id: 't', visible_tag_name: '常連のお客さま', max_bookings_per_friend: 1 }, '申込者を見る'],
  full: [{ ...base, total_active: 20 }, '申込者を見る'],
  ended: [{ ...base, lifecycle_status: 'ended', next_slot_starts_at: null, latest_past_slot_starts_at: day(-3, '18:00') }, '申込者を見る'],
  slotsfailed: [{ ...base, requires_approval: 1, pending_count: 2 }, '申込者を見る', true],
  noimage: [{ ...base, image_url: null, venue_name: null, reminder_day_before_enabled: 0, reminder_hours_before: null }, '申込者を見る'],
}

function facts() {
  const panel = document.querySelector('[role="dialog"]'), box = panel.getBoundingClientRect()
  const wide = [...panel.querySelectorAll('*')].filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.right > box.right + 0.5 || r.left < box.left - 0.5) }).map(e => `${e.tagName}.${String(e.className).slice(0, 40)}`)
  const overlap = [...panel.querySelectorAll('[data-detail-fact]')].filter(row => { const dt = row.querySelector('dt').getBoundingClientRect(), dd = row.querySelector('dd').getBoundingClientRect(); return dt.right > dd.left + 0.5 && dt.bottom > dd.top + 0.5 }).map(row => row.getAttribute('data-detail-fact'))
  const buttons = [...panel.querySelectorAll('footer button, footer a')].map(b => b.textContent.trim()).filter(t => t && t !== '…' && !/操作/.test(t))
  const type = [...panel.querySelectorAll('[data-detail-fact]')].map(row => { const dt = getComputedStyle(row.querySelector('dt')), dd = getComputedStyle(row.querySelector('dd')); return { id: row.getAttribute('data-detail-fact'), label: dt.fontSize, value: dd.fontSize, stacked: row.querySelector('dd').getBoundingClientRect().top >= row.querySelector('dt').getBoundingClientRect().bottom - 1 } })
  return { type, wide, overlap, names: (panel.textContent.match(/2026大忘年会/g) ?? []).length, described: panel.getAttribute('aria-describedby'), buttons, primary: panel.querySelector('footer [data-variant="primary"], footer [class*="primary"]')?.textContent.trim() }
}

for (const width of [1152, 1440]) for (const [name, [item, primary, slotsFailed = false]] of Object.entries(CASES)) {
  test(`イベントの右の欄：${name}（${width}）`, async () => {
    const browser = await connectGuardBrowser(), page = await browser.newPage({ deviceScaleFactor: 2, reducedMotion: 'reduce' })
    try {
      await page.setViewportSize({ width, height: 900 })
      await page.setContent(`<html data-theme="v8"><style>${css}*,*::before,*::after{transition:none!important;animation:none!important}</style><div id="root"></div></html>`)
      await page.evaluate(value => { globalThis.fixture = value }, { item, slots, slotsFailed })
      await page.addScriptTag({ content: compiled.outputFiles[0].text })
      await page.getByRole('dialog', { name: '2026大忘年会' }).waitFor()
      await page.evaluate(() => document.fonts.ready)
      const m = await page.evaluate(facts)
      if (process.env.EVENT_DRAWER_OUT) { mkdirSync(process.env.EVENT_DRAWER_OUT, { recursive: true }); await page.getByRole('dialog').screenshot({ path: `${process.env.EVENT_DRAWER_OUT}/drawer-${width}-${name}.png` }) }
      assert.deepEqual(m.wide, [], '欄の横はみ出し0')
      assert.deepEqual(m.overlap, [], '内容の行の項目名と中身が重ならない')
      assert.deepEqual(m.type.filter(t => t.label !== '12px' || t.value !== '14px' || !t.stacked), [], '開催の内容は共通の項目（項目名12の下に中身14）')
      if (slotsFailed) {
        /* 回が読めないときの知らせは、開いてすぐの画面（高さ900）の中で見え、読み直しを押せる。 */
        const seen = await page.evaluate(() => { const n = document.querySelector('[data-event-slots-failed]'), b = n && [...n.querySelectorAll('button')].find(x => x.textContent.includes('もう一度読み込む')); const r = b?.getBoundingClientRect(); return r ? { top: r.top, bottom: r.bottom, h: innerHeight } : null })
        assert.ok(seen && seen.top >= 0 && seen.bottom <= seen.h, `読み直しのボタンが最初の画面に見える ${JSON.stringify(seen)}`)
      }
      assert.equal(m.names, 1, '名前は頭に1回だけ')
      assert.equal(m.described, null, '頭に日時と場所を詰めない')
      assert.ok(m.buttons.includes(primary), `状態に合うボタン ${m.buttons}`)
      assert.equal(m.buttons.at(-1), primary, `主ボタンは右端 ${m.buttons}`)
    } finally { await browser.close() }
  })
}
