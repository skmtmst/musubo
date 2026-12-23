// LINE来店フォローのカードは、同じ段のカードの中の行（題・いつ送るか・札・見本・見本の案内・下の操作・注意の文）が
// カードをまたいでそろう。どれかのカードだけに行が増えても、見本や下のリンクがずれないことを実ブラウザで測る（差 1px まで）。
// 1段目と2段目の見本の大きさも同じ。CARD_ALIGN_OUT を付けると各状態の写真を書き出す（目で見る用）。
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
import {FollowupBoard} from './src/v8/restaurant/line-followup/followup-board';
createRoot(document.getElementById('root')).render(<main className='page'><FollowupBoard accountId='a' storeId='s' storeName='見本の店' role='owner'/></main>);` },
  bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic', tsconfig: `${webRoot}/tsconfig.json`,
  define: { 'process.env.NODE_ENV': '"production"', 'process.env.NEXT_PUBLIC_API_URL': '"http://127.0.0.1:8788"' },
  // setContent の頁は安全な文脈ではなく crypto.randomUUID が無いので、試験だけ足す。
  banner: { js: 'var process={env:{NODE_ENV:"production",NEXT_PUBLIC_API_URL:"http://127.0.0.1:8788"}};if(!crypto.randomUUID){let n=0;crypto.randomUUID=()=>"00000000-0000-4000-8000-"+String(++n).padStart(12,"0")}' },
  plugins: [{ name: 'fixture', setup(b) {
    b.onResolve({ filter: /^next\/navigation$/ }, () => ({ path: 'navigation', namespace: 'fixture' }))
    b.onResolve({ filter: /^next\/link$/ }, () => ({ path: 'link', namespace: 'fixture' }))
    b.onResolve({ filter: /^@\/lib\/api\/helpers\/restaurant-followup-board$/ }, () => ({ path: 'board-api', namespace: 'fixture' }))
    b.onLoad({ filter: /.*/, namespace: 'fixture' }, args => ({ contents: args.path === 'navigation' ? 'export const useRouter=()=>({push(){},replace(){},prefetch(){},back(){}});export const usePathname=()=>"/restaurant-test/line-followup";export const useSearchParams=()=>new URLSearchParams();' : args.path === 'board-api' ? 'import {defaultRestaurantReservationForm} from "@line-crm/shared";export const followupBoardApi={read:async()=>{const s=structuredClone(globalThis.snapshot);s.form.definition=defaultRestaurantReservationForm();return s}};' : 'import React from "react";export default function Link(p){return React.createElement("a",p)}', resolveDir: webRoot }))
    b.onLoad({ filter: /\.module\.css$/ }, args => {
      const prefix = `align_${sheets.length}_`, names = {}
      const css = readFileSync(args.path, 'utf8').replace(/\.([A-Za-z][\w-]*)/g, (_, name) => { names[name] = prefix + name; return `.${names[name]}` })
      sheets.push(css.replace(/:global\(([^()]+)\)/g, '$1'))
      return { contents: `export default ${JSON.stringify(names)}`, loader: 'js' }
    })
    b.onLoad({ filter: /\.css$/ }, async args => { sheets.push(await compileUiStyles(args.path)); return { contents: '', loader: 'js' } })
  } }],
})
const css = [await compileUiStyles(fileURLToPath(new URL('../../src/app/globals.css', import.meta.url)), ['sr-only']), ...sheets].join('\n')

const ORDER = ['reservation_created', 'reservation_24h', 'reservation_2h', 'post_visit', 'review_request', 'waitlist_invited', 'anniversary_before']
const NAMES = { reservation_created: '予約したとき', reservation_24h: '前日の確認', reservation_2h: '当日の来店前', post_visit: '来店のお礼', review_request: '口コミのお願い', waitlist_invited: 'キャンセル待ちの案内', anniversary_before: '記念日の前' }
const timing = t => t === 'anniversary_before' ? { mode: 'time', offsetDays: -7, sendAtTime: '10:00' } : t === 'reservation_24h' ? { mode: 'time', offsetDays: -1, sendAtTime: '18:00' } : { mode: 'countdown', offsetMinutes: t === 'reservation_2h' ? -120 : t === 'post_visit' ? 180 : 0 }
/** 全部作成待ち（送り方が無い）・混ざった状態（予約したときだけ作成待ち）・全部送信中。 */
function snapshot(mode, form) {
  const content = t => ({ timing: timing(t), messageParts: [{ messageType: 'text', messageContent: `${NAMES[t]}の本文です。ご来店をお待ちしております。` }] })
  const enabled = t => mode !== 'mixed' || ['reservation_created', 'reservation_24h', 'reservation_2h'].includes(t)
  const engines = mode === 'pending' ? [] : ORDER.filter(t => !(mode === 'mixed' && t === 'reservation_created')).map(t => ({
    trigger: t, engine: ['reservation_24h', 'reservation_2h', 'anniversary_before'].includes(t) ? 'reminder' : 'automation', targetId: `resource-${t}`, targetVersion: 1, contentRevision: 'r1',
    enabled: enabled(t), effectiveSendingStatus: mode === 'sending' || t === 'reservation_24h' ? 'active' : 'stopped', reason: mode === 'sending' ? null : 'まだ送っていません',
    detailPath: `/automations/drafts?id=resource-${t}`, editorContent: content(t),
  }))
  return {
    page: { setup: { notUsing: false, decidedAt: null, version: 0 }, template: null, bindings: [], jobs: [], editor: 'common_scenario', rows: ORDER.map(t => ({ store_id: 's', trigger: t, enabled: enabled(t), version: 1, step_id: null, initial_key: t, default_offset_minutes: 0, initial_message: `${NAMES[t]}の本文` })) },
    board: { testRecipient: { state: 'ready', recipientKind: 'self', recipient: { id: 'self', displayName: '本人', pictureUrl: null } }, legacyContents: ORDER.map(t => ({ trigger: t, content: content(t) })), engines },
    form: { version: 0, definition: form }, reviewCount: 3,
  }
}

async function mount(page, width, mode) {
  if (!page.errors) { page.errors = []; page.on('pageerror', e => page.errors.push(e.message)) }
  await page.setViewportSize({ width, height: 2200 })
  await page.setContent(`<html data-theme="v8"><style>${css}body{margin:0}.page{margin-left:240px;padding:24px 36px;container:v8-page/inline-size}*,*::before,*::after{transition:none!important;animation:none!important}</style><div id="root"></div></html>`)
  await page.evaluate(value => { globalThis.snapshot = value }, snapshot(mode, null))
  await page.addScriptTag({ content: compiled.outputFiles[0].text })
  await page.getByRole('article', { name: '予約の回答フォーム' }).waitFor({ timeout: 10000 }).catch(async error => {
    throw new Error(`カードが出ない：${page.errors?.join(' / ')} ${(await page.locator('body').innerText()).slice(0, 300)} ${error.message}`)
  })
  await page.evaluate(() => document.fonts.ready)
}

/** 段ごとに、同じ番目の行の上端の差と、見本の大きさを測る。 */
function measure() {
  const grid = document.querySelector('[data-card-align-rows]') ?? document.querySelector('[data-card-columns]'), cards = [...grid.querySelectorAll(':scope > article')]
  const items = card => { const lead = card.querySelector(':scope > [data-card-lead]'); return [...(lead ? lead.children : []), ...[...card.children].filter(c => c !== lead)] }
  const rows = new Map()
  for (const card of cards) { const top = Math.round(card.getBoundingClientRect().top); rows.set(top, [...(rows.get(top) ?? []), card]) }
  const spread = [], samples = []
  for (const [top, group] of rows) {
    const lists = group.map(items)
    const count = Math.max(...lists.map(l => l.length))
    for (let i = 0; i < count; i++) {
      const tops = lists.map(l => l[i]?.getBoundingClientRect().top).filter(v => v !== undefined)
      spread.push({ row: top, index: i, diff: Math.max(...tops) - Math.min(...tops), counts: lists.map(l => l.length) })
    }
    for (const card of group) { const s = card.querySelector('[class*="sample"]').getBoundingClientRect(); samples.push({ row: top, name: card.getAttribute('aria-label'), top: s.top, width: Math.round(s.width * 10) / 10, height: Math.round(s.height * 10) / 10 }) }
  }
  const linksTops = cards.map(c => c.querySelector('a[href^="/automations"]')?.getBoundingClientRect().top).filter(Boolean)
  return { columns: getComputedStyle(grid).gridTemplateColumns.split(' ').length, rows: rows.size, spread, samples, names: cards.slice(0, 4).map(c => c.getAttribute('aria-label')), linksTops}
}

for (const width of [1152, 1440]) for (const mode of ['pending', 'mixed', 'sending']) {
  test(`同じ段のカードは行ごとにそろい、見本の大きさも同じ（${width}・${mode}）`, async () => {
    const browser = await connectGuardBrowser(), page = await browser.newPage({ deviceScaleFactor: 1, reducedMotion: 'reduce' })
    try {
      await mount(page, width, mode)
      const m = await page.evaluate(measure)
      if (process.env.CARD_ALIGN_OUT) { mkdirSync(process.env.CARD_ALIGN_OUT, { recursive: true }); await page.screenshot({ path: `${process.env.CARD_ALIGN_OUT}/followup-${width}-${mode}.png`, fullPage: true }) }
      if (width === 1440) assert.deepEqual(m.names, ['予約の回答フォーム', '予約したとき', '前日の確認', '当日の来店前'], '1段目の並び')
      assert.ok(m.rows >= 2)
      assert.ok(m.spread.every(s => new Set(s.counts).size === 1), `どのカードも同じ数の行を出す ${JSON.stringify(m.spread.filter(s => new Set(s.counts).size !== 1))}`)
      const bad = m.spread.filter(s => s.diff > 1)
      assert.deepEqual(bad, [], '同じ番目の行の上端はカードをまたいで 1px 以内')
      const tops = new Map(); for (const s of m.samples) tops.set(s.row, [...(tops.get(s.row) ?? []), s.top])
      for (const [, list] of tops) assert.ok(Math.max(...list) - Math.min(...list) <= 1, `見本の上端がそろう（札の無い予約の回答フォームも） ${list}`)
      const sizes = new Set(m.samples.map(s => `${s.width}x${s.height}`))
      assert.equal(sizes.size, 1, `1段目と2段目の見本の大きさが同じ ${[...sizes]}`)
    } finally { await browser.close() }
  })
}
