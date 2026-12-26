// 予約の盤（時間×卓）の印刷を、ブラウザの「背景のグラフィック」が切れた状態（printBackground:false）で PDF にして見張る。
// 格子（30分は細く・1時間ははっきり）・行の線・予約の枠が罫線で出ること、卓の名前・日付の書き方・横向きの用紙を確かめ、
// 格子を消すと落ちること（故障対照）も同じ試験で確かめる。PDF_OUT を付けると PDF を書き出す（目で見る用）。
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { inflateSync } from 'node:zlib'
import { createRequire } from 'node:module'
import { connectGuardBrowser } from './browser-session.mjs'
import { compileUiStyles } from './compile-ui-styles.mjs'

const require = createRequire(import.meta.url), fromVitest = createRequire(require.resolve('vitest/package.json'))
const { build } = createRequire(fromVitest.resolve('vite'))('esbuild')
const webRoot = fileURLToPath(new URL('../..', import.meta.url)), sheets = []
const compiled = await build({
  stdin: { resolveDir: webRoot, loader: 'tsx', contents: `
import React from 'react';import {createRoot} from 'react-dom/client';
import ReservationBoard from './src/components/shared/reservation-board';
function Fixture(){const f=globalThis.fixture;
 return <main><ReservationBoard kind={f.kind??'seats'} axis={f.axis??'resource'} columns={f.columns} entries={f.entries} nextDayEntries={f.nextDayEntries} closures={f.closures} openingHours={f.openingHours} resources={f.resources} resourceNames={f.names} dates={f.dates??['2026-12-23']} loadPrintEntries={f.withLoader?()=>globalThis.loadPrintEntries():undefined} onOpen={()=>{}} title='12月23日（水）の予約' printContext='見本の店 ／ 有効な予約・押さえ'/></main>}
createRoot(document.getElementById('root')).render(<Fixture/>);` },
  bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic', tsconfig: `${webRoot}/tsconfig.json`,
  define: { 'process.env': '{}', 'process.env.NODE_ENV': '"production"', 'process.env.NEXT_PUBLIC_API_URL': '"http://127.0.0.1:8788"' },
  plugins: [{ name: 'fixture', setup(b) {
    b.onResolve({ filter: /^next\/navigation$/ }, () => ({ path: 'navigation', namespace: 'fixture' }))
    b.onResolve({ filter: /^next\/link$/ }, () => ({ path: 'link', namespace: 'fixture' }))
    b.onLoad({ filter: /.*/, namespace: 'fixture' }, args => ({ contents: args.path === 'navigation' ? 'export const useRouter=()=>({push(){},replace(){},prefetch(){}});export const usePathname=()=>"/fixture";export const useSearchParams=()=>new URLSearchParams();' : 'import React from "react";export default function Link(p){return React.createElement("a",p)}', resolveDir: webRoot }))
    b.onLoad({ filter: /\.module\.css$/ }, args => {
      const prefix = `print_${sheets.length}_`, names = {}
      const css = readFileSync(args.path, 'utf8').replace(/\.([A-Za-z][\w-]*)/g, (_, name) => { names[name] = prefix + name; return `.${names[name]}` })
      sheets.push(css.replace(/:global\(([^()]+)\)/g, '$1'))
      return { contents: `export default ${JSON.stringify(names)}`, loader: 'js' }
    })
    b.onLoad({ filter: /\.css$/ }, async args => { sheets.push(await compileUiStyles(args.path)); return { contents: '', loader: 'js' } })
  } }],
})
const css = [await compileUiStyles(fileURLToPath(new URL('../../src/app/globals.css', import.meta.url)), ['sr-only']), ...sheets].join('\n')

const at = hm => new Date(`2026-12-23T${hm}:00+09:00`).toISOString()
/** 卓16・11〜23時・確定／押さえ／取消／要対応／重なり／アレルギー。empty は予約なし（既定の17〜23時）。 */
function fixture(mode) {
  const resources = Array.from({ length: 16 }, (_, i) => ({ id: `t${i + 1}`, label: String(i + 1), active: true, capacity: i < 4 ? 2 : i < 8 ? 4 : 6, groupLabel: i < 8 ? '1階' : '2階' }))
  const names = Object.fromEntries(resources.map((r, i) => [r.id, `${i + 1} ${i < 4 ? 'カウンター' : 'テーブル'}${i + 1}`]))
  const base = { kind: 'seats', version: 1, scopeId: 's', source: 'line', dining: null }
  const entries = mode === 'empty' ? [] : [
    { ...base, id: 'a', startsAt: at('11:00'), endsAt: at('13:00'), status: 'confirmed', customerName: '山田 花子', guestCount: 2, resourceIds: ['t1'], courseName: '季節のおまかせコース', currentAllergy: 'えび・かに' },
    { ...base, id: 'b', startsAt: at('18:00'), endsAt: at('20:00'), status: 'confirmed', customerName: '佐藤 太郎', guestCount: 4, resourceIds: ['t5'], courseName: null },
    { ...base, id: 'c', startsAt: at('19:30'), endsAt: at('21:30'), status: 'pending', holdExpiresAt: '2099-01-01T00:00:00Z', customerName: '押さえ', guestCount: 4, resourceIds: ['t6'], courseName: null },
    { ...base, id: 'd', startsAt: at('17:00'), endsAt: at('19:00'), status: 'cancelled', customerName: '鈴木 一郎', guestCount: 2, resourceIds: ['t2'], courseName: null },
    { ...base, id: 'e', startsAt: at('20:00'), endsAt: at('22:00'), status: 'requested', customerName: '高橋 美咲', guestCount: 6, resourceIds: ['t9'], courseName: '飲み放題付き', currentAllergy: '小麦' },
    { ...base, id: 'f', startsAt: at('21:00'), endsAt: at('23:00'), status: 'confirmed', customerName: '伊藤 健', guestCount: 6, resourceIds: ['t16'], courseName: '席のみ' },
    { ...base, id: 'g', startsAt: at('21:30'), endsAt: at('23:00'), status: 'confirmed', customerName: '重なり 確認', guestCount: 2, resourceIds: ['t16'], courseName: null },
    // 画面では濃い地に白い文字の状態（来店中）。背景が切れても文字が消えないことを見る。
    { ...base, id: 'h', startsAt: at('12:00'), endsAt: at('13:30'), status: 'seated', customerName: '来店中 さま', guestCount: 3, resourceIds: ['t3'], courseName: null },
  ]
  return { resources, names, entries }
}

async function openPrint(page, mode, broken = false, extra = {}) {
  await page.emulateMedia({ media: 'screen' })
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.setContent(`<html data-theme="v8"><style>${css}*,*::before,*::after{transition:none!important;animation:none!important}${broken ? '[data-board-paper] i{display:none!important}' : ''}</style><div id="root"></div></html>`)
  await page.evaluate(value => { globalThis.fixture = value }, { ...fixture(mode), ...extra })
  await page.addScriptTag({ content: compiled.outputFiles[0].text })
  await page.getByRole('button', { name: '印刷' }).first().waitFor()
  // 印刷の写しは window.print の直後に閉じる。試験では印刷を呼ぶ前で止め、写しを開いたままにする。
  await page.evaluate(() => { window.requestAnimationFrame = () => 0 })
  await page.getByRole('button', { name: '印刷' }).first().click()
  await page.locator(extra.axis && extra.axis !== 'resource' ? '[data-reservation-print]' : '[data-reservation-print] [data-board-paper]').first().waitFor({ state: 'attached' })
  await page.emulateMedia({ media: 'print' })
}

/** 印刷の見た目で、線・文字の色と太さを読む。 */
function paperFacts() {
  const lum = c => { const [r, g, b] = c.match(/\d+(\.\d+)?/g).map(Number); return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 }
  const root = document.querySelector('[data-reservation-print]')
  const board = root.querySelector('[data-board-paper]')
  const rows = [...board.querySelectorAll('tbody tr')]
  const grid = [...board.querySelectorAll('tbody tr:first-child i[data-grid]')].map(i => { const s = getComputedStyle(i); return { kind: i.dataset.grid, width: parseFloat(s.borderLeftWidth), style: s.borderLeftStyle, lum: lum(s.borderLeftColor), visible: s.display !== 'none' } })
  const cellLine = getComputedStyle(board.querySelector('tbody td')).borderBottom
  const bookings = [...board.querySelectorAll('tbody [data-state]')].map(b => { const s = getComputedStyle(b); return { state: b.dataset.state, text: b.innerText.replace(/\s+/g, ' '), ink: lum(s.color), left: parseFloat(s.borderLeftWidth), leftLum: lum(s.borderLeftColor), style: s.borderTopStyle } })
  const head = board.querySelector('thead'), times = [...board.querySelectorAll('thead [style]')].map(t => t.textContent)
  return {
    period: root.querySelector('[data-print-period]')?.textContent, legend: root.querySelector('[data-paper-legend]')?.innerText.replace(/\s+/g, ' ').trim(),
    screenLegend: [...root.querySelectorAll('[aria-label="予約の状態"],[role="list"]')].some(e => e.getBoundingClientRect().height > 0), rows: rows.length, names: rows.map(r => r.querySelector('th').innerText.split('\n')[0]),
    grid, cellLine, bookings, headDisplay: getComputedStyle(head).display, times, overflow: board.getBoundingClientRect().right > document.documentElement.clientWidth + 0.5,
  }
}

/** PDF の描画命令から、指定の灰色で塗った回数を数える（罫線は塗りの四角として描かれる）。 */
function pdfPaint(buffer) {
  const text = buffer.toString('latin1'), ops = []
  for (const m of text.matchAll(/stream\r?\n/g)) {
    const start = m.index + m[0].length, end = text.indexOf('endstream', start)
    try { ops.push(inflateSync(buffer.subarray(start, end)).toString('latin1')) } catch {}
  }
  const all = ops.join('\n')
  // Chrome の PDF は「.2902 .2902 .2902 rg」の形（先頭の0なし・小数4桁）で塗りの色を書く。
  const count = hex => { const v = (parseInt(hex, 16) / 255).toFixed(4).replace(/^0/, '').replace(/0+$/, '').replace(/\.$/, ''), e = v.replace('.', '\\.'); return (all.match(new RegExp(`(^|\\s)${e} ${e} ${e} rg\\b`, 'g')) ?? []).length }
  const chars = new Set()
  for (const block of all.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const pair of block[1].matchAll(/<[0-9A-Fa-f]+>\s*<([0-9A-Fa-f]+)>/g)) {
      const hex = pair[1]
      for (let i = 0; i + 4 <= hex.length; i += 4) chars.add(String.fromCharCode(parseInt(hex.slice(i, i + 4), 16)))
    }
  }
  for (const block of all.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const range of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      const span = parseInt(range[2], 16) - parseInt(range[1], 16), base = parseInt(range[3], 16)
      for (let d = 0; d <= span && d < 256; d++) chars.add(String.fromCharCode(base + d))
    }
  }
  return { pages: (text.match(/\/Type\s*\/Page[^s]/g) ?? []).length, hourGrid: count('4a'), halfGrid: count('9a'), bookingFrame: count('22'), unicodeChars: [...chars].join('') }
}

async function pdf(page, name, landscape) {
  const buffer = await page.pdf({ printBackground: false, preferCSSPageSize: landscape === undefined, ...(landscape === undefined ? {} : { format: 'A4', landscape }) })
  if (process.env.PDF_OUT) { mkdirSync(process.env.PDF_OUT, { recursive: true }); writeFileSync(`${process.env.PDF_OUT}/${name}.pdf`, buffer) }
  return pdfPaint(buffer)
}

test('予約の盤の印刷は、背景のグラフィックが切れていても格子・行・予約の枠を罫線で出し、卓の名前・日付・状態の違いが読める', async () => {
  const browser = await connectGuardBrowser(), page = await browser.newPage()
  try {
    await openPrint(page, 'full')
    const f = await page.evaluate(paperFacts)
    assert.equal(f.period, '2026年12月23日（水）')
    assert.equal(f.rows, 16)
    assert.deepEqual(f.names.slice(0, 2), ['1 カウンター1', '2 カウンター2'], '卓の番号だけでなく名前も出す')
    assert.equal(f.headDisplay, 'table-header-group', '時刻の見出しは各ページにくり返す')
    assert.deepEqual(f.times, ['11:00', '12:00', '13:00', '14:00', '15:00', '16:00', '17:00', '18:00', '19:00', '20:00', '21:00', '22:00', '23:00'], '11〜23時と右端の23:00')
    const hour = f.grid.filter(g => g.kind === 'hour'), half = f.grid.filter(g => g.kind === 'half')
    assert.equal(hour.length, 13); assert.equal(half.length, 12)
    assert.ok(hour.every(g => g.visible && g.width >= 1 && g.lum < 0.35), `1時間の線ははっきり：${JSON.stringify(hour[0])}`)
    assert.ok(half.every(g => g.visible && g.width > 0 && g.width < hour[0].width && g.lum < 0.7), `30分の線は細く、白黒でも見える：${JSON.stringify(half[0])}`)
    assert.match(f.cellLine, /solid/, '卓の行の線を罫線で引く')
    assert.ok(f.bookings.length >= 6 && f.bookings.every(b => b.ink < 0.3 && b.left >= 1.5), '予約の文字は濃く、左の線で形が分かる')
    const by = s => f.bookings.find(b => b.state === s)
    assert.match(by('confirmed').text, /山田 花子 2名 11:00〜13:00 季節のおまかせコース ⚠ えび・かに/)
    assert.equal(by('hold').style, 'dashed', '押さえは破線')
    assert.equal(by('cancelled').style, 'dotted', '取消は点線')
    assert.equal(by('attention').style, 'double', '重なりは二重線')
    assert.equal(f.overflow, false, '印刷の盤は用紙の幅に収まる')
    assert.equal(f.legend, '確定 押さえ・承認待ち 取消・休み 重なり・無断取消 太い縦線＝1時間・細い縦線＝30分', '線の種類の見本を出す')
    assert.equal(f.screenLegend, false, '背景が切れると空になる画面の色の見本は出さない')
    const landscape = await pdf(page, 'board-full-a4-landscape')
    assert.ok(landscape.hourGrid > 0 && landscape.halfGrid > 0 && landscape.bookingFrame > 0, `PDF に格子と予約の枠が出る：${JSON.stringify(landscape)}`)
    // page.pdf の後は「印刷の後」の合図で写しが閉じるので、縦は開き直して出す。
    // 横向きは CSS の既定。縦に差し替えても盤が崩れないことも見る。
    await openPrint(page, 'full')
    await page.addStyleTag({ content: '@page reservation-board { size: A4 portrait; }' })
    const portraitFacts = await page.evaluate(paperFacts)
    const portrait = await pdf(page, 'board-full-a4-portrait')
    assert.ok(portrait.hourGrid > 0 && portrait.halfGrid > 0, `縦でも格子が出る：${JSON.stringify(portrait)}`)
    assert.equal(portraitFacts.rows, 16)
    // 故障対照：格子の線を消すと、PDF から格子が無くなったことを検出できる。
    await openPrint(page, 'full', true)
    const broken = await pdf(page, 'board-broken')
    assert.equal(broken.hourGrid, 0, '格子を消すと PDF に1時間の線が無い（見張りが効いている）')
    assert.equal(broken.halfGrid, 0)
  } finally { await browser.close() }
})

test('予約が無い日の印刷も、既定の17〜23時の格子と卓の名前を出す', async () => {
  const browser = await connectGuardBrowser(), page = await browser.newPage()
  try {
    await openPrint(page, 'empty')
    const f = await page.evaluate(paperFacts)
    assert.deepEqual(f.times, ['17:00', '18:00', '19:00', '20:00', '21:00', '22:00', '23:00'])
    assert.equal(f.rows, 16); assert.equal(f.bookings.length, 0)
    const out = await pdf(page, 'board-empty-a4-landscape')
    assert.ok(out.hourGrid > 0 && out.halfGrid > 0, JSON.stringify(out))
  } finally { await browser.close() }
})

test('月・人の担当の盤・一覧の印刷も、背景が切れても予約の文字と枠が濃く読める', async () => {
  const browser = await connectGuardBrowser(), page = await browser.newPage()
  try {
    const ink = () => {
      const lum = c => { const [r, g, b] = c.match(/\d+(\.\d+)?/g).map(Number); return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 }
      return [...document.querySelectorAll('[data-reservation-print] [data-booking-state]')].filter(e => e.getBoundingClientRect().height > 0)
        .map(e => ({ state: e.dataset.bookingState, ink: lum(getComputedStyle(e).color), border: lum(getComputedStyle(e).borderTopColor) }))
    }
    const people = fixture('full'), staff = { resources: people.resources.slice(0, 4).map((r, i) => ({ ...r, id: `s${i}`, label: `担当${i + 1}` })), names: {} }
    const peopleEntries = [
      { id: 'p1', kind: 'people', version: 1, scopeId: 's', source: 'line', startsAt: at('10:00'), endsAt: at('11:00'), status: 'seated', customerName: '来店中 さま', guestCount: 1, resourceIds: ['s0'], courseName: 'カット' },
      { id: 'p2', kind: 'people', version: 1, scopeId: 's', source: 'line', startsAt: at('13:00'), endsAt: at('14:00'), status: 'confirmed', customerName: '確定 さま', guestCount: 1, resourceIds: ['s1'], courseName: 'カラー' },
    ]
    for (const [name, extra] of [
      ['month', { axis: 'month', dates: ['2026-12-23'] }],
      ['list', { axis: 'list' }],
      ['people', { kind: 'people', entries: peopleEntries, ...staff }],
    ]) {
      await openPrint(page, 'full', false, extra)
      const marks = await page.evaluate(ink)
      if (name === 'month') assert.equal(await page.locator('[data-print-period]').textContent(), '2026年12月', '月の印刷は月で書く')
      assert.ok(marks.every(m => m.ink < 0.35), `${name}：予約の文字は地の色に頼らず濃い ${JSON.stringify(marks)}`)
      if (name === 'month') assert.ok(marks.some(m => m.state === 'active'), '来店中（画面では濃い地に白い文字）も見ている')
      await pdf(page, `board-${name}-a4-landscape`)
    }
  } finally { await browser.close() }
})

test('未配席の囲みは紙でも線で囲み、盤と離れる。日付の見出しは盤と別のページに分かれない', async () => {
  const browser = await connectGuardBrowser(), page = await browser.newPage()
  try {
    const { entries } = fixture('full')
    const free = Array.from({ length: 5 }, (_, i) => ({ ...entries[1], id: `free${i}`, customerName: `未配席 ${i + 1}`, resourceIds: [] }))
    await openPrint(page, 'full', false, { entries: [...entries, ...free], dates: ['2026-12-23', '2026-12-24', '2026-12-25'] })
    const facts = await page.evaluate(() => {
      const root = document.querySelector('[data-reservation-print]'), board = root.querySelector('[data-board-paper]')
      const panel = board.previousElementSibling, style = getComputedStyle(panel)
      return {
        text: panel.innerText, border: parseFloat(style.borderTopWidth), style: style.borderTopStyle,
        gap: board.getBoundingClientRect().top - panel.getBoundingClientRect().bottom,
        dates: [...root.querySelectorAll('h3')].filter(h => /年.*日/.test(h.textContent)).map(h => getComputedStyle(h).breakAfter),
        rows: [...panel.querySelectorAll('li')].map(r => getComputedStyle(r).breakInside),
      }
    })
    assert.match(facts.text, /未配席/)
    assert.ok(facts.border > 0 && facts.style === 'solid', `囲みの線が出る：${JSON.stringify(facts)}`)
    assert.ok(facts.gap >= 7, `囲みと盤の間を空ける：${facts.gap}`)
    assert.deepEqual(facts.dates, ['avoid', 'avoid', 'avoid'])
    assert.ok(facts.rows.length > 0 && facts.rows.every(v => v === 'avoid'), JSON.stringify(facts.rows))
    await pdf(page, 'board-unassigned-multiday')
  } finally { await browser.close() }
})

test('営業時間の外で予約・押さえ・休みが無い時間帯は斜線の帯にまとめ、重なり・休み・取消・無断取消・長い名前・アレルギーが切れず重ならない', async () => {
  const browser = await connectGuardBrowser(), page = await browser.newPage()
  try {
    const prev = hm => new Date(`2026-12-22T${hm}:00+09:00`).toISOString()
    const next = hm => new Date(`2026-12-24T${hm}:00+09:00`).toISOString()
    const base = { kind: 'seats', version: 1, scopeId: 's', source: 'line', dining: null, holdExpiresAt: null }
    const resources = [
      { id: 't1', label: 'T1', active: true, capacity: 2 },
      { id: 't2', label: 'T2', active: true, capacity: 4 },
      { id: 't3', label: 'T3', active: true, capacity: 4 },
      { id: 't4', label: 'T4', active: true, capacity: 6 },
    ]
    const names = { t1: 'T1 カウンター', t2: 'T2 窓側卓', t3: 'T3 テラス', t4: 'T4 個室' }
    const openingHours = Array.from({ length: 7 }, (_, weekday) => ({ weekday, periods: [{ opensAt: '17:00', closesAt: '24:00' }] }))
    const closures = [{
      id: 'cl-1', storeId: 's', name: '点検', startDate: '2026-12-23', endDate: '2026-12-23', allDay: false,
      startTime: '17:00', endTime: '19:00', kind: 'maintenance', memo: '空調点検', tableIds: ['t3'],
      notifyMedia: false, createdBy: null, createdByName: null, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', version: 1,
    }]
    const entries = [
      { ...base, id: 'c0', startsAt: prev('23:00'), endsAt: at('01:00'), status: 'confirmed', customerName: '前夜からの予約', guestCount: 2, resourceIds: ['t1'], courseName: 'おまかせコース' },
      { ...base, id: 'c1', startsAt: at('18:00'), endsAt: at('20:30'), status: 'confirmed', customerName: '株式会社見本商事営業第一部長谷川まりあ', guestCount: 4, resourceIds: ['t2'], courseName: '季節のコース', currentAllergy: 'えび・かに' },
      { ...base, id: 'c2', startsAt: at('17:30'), endsAt: at('19:00'), status: 'cancelled', customerName: '取消 見本', guestCount: 2, resourceIds: ['t1'], courseName: '席のみ' },
      { ...base, id: 'c3', startsAt: at('20:00'), endsAt: at('21:30'), status: 'no_show', customerName: '無断取消 見本', guestCount: 2, resourceIds: ['t1'], courseName: 'おまかせコース' },
      { ...base, id: 'c4', startsAt: at('19:30'), endsAt: at('21:30'), status: 'pending', holdExpiresAt: '2099-01-01T00:00:00Z', customerName: '押さえ', guestCount: 4, resourceIds: ['t3'], courseName: '席のみ' },
      { ...base, id: 'c5', startsAt: at('19:00'), endsAt: at('21:00'), status: 'confirmed', customerName: '重なり 一組目', guestCount: 4, resourceIds: ['t4'], courseName: 'おまかせコース', currentAllergy: 'そば' },
      { ...base, id: 'c6', startsAt: at('19:30'), endsAt: at('21:30'), status: 'confirmed', customerName: '重なり 二組目', guestCount: 6, resourceIds: ['t4'], courseName: 'おまかせコース', currentAllergy: '落花生' },
    ]
    const nextDayEntries = [
      { ...base, id: 'c7', startsAt: next('01:00'), endsAt: next('03:00'), status: 'confirmed', customerName: '明け方 見本', guestCount: 2, resourceIds: ['t2'], courseName: 'おまかせコース' },
      { ...base, id: 'c8', startsAt: at('22:00'), endsAt: next('01:30'), status: 'confirmed', customerName: '夜通し 見本', guestCount: 2, resourceIds: ['t1'], courseName: 'おまかせコース' },
    ]
    await openPrint(page, 'empty', false, { resources, names, entries, nextDayEntries, closures, openingHours })
    const check = await page.evaluate(() => {
      const root = document.querySelector('[data-reservation-print]')
      const board = root.querySelector('[data-board-paper]')
      const context = root.querySelector('p.text-body')?.textContent ?? ''
      const legend = root.querySelector('[data-paper-legend]')?.innerText.replace(/\s+/g, ' ').trim() ?? ''
      const cutLabel = board.querySelector('[data-paper-cut-label]')?.innerText.replace(/\s+/g, ' ').trim() ?? ''
      const times = [...board.querySelectorAll('thead [style]')].map(el => ({ text: el.textContent, r: el.getBoundingClientRect() }))
      const timeCollisions = []
      for (let i = 0; i < times.length; i++) {
        for (let j = i + 1; j < times.length; j++) {
          if (times[i].r.right > times[j].r.left + 0.5 && times[j].r.right > times[i].r.left + 0.5) timeCollisions.push([times[i].text, times[j].text])
        }
      }
      const boxes = [...board.querySelectorAll('tbody [data-state]')].map(el => {
        const r = el.getBoundingClientRect(), last = el.lastElementChild?.getBoundingClientRect()
        return { state: el.dataset.state, style: getComputedStyle(el).borderTopStyle, text: el.innerText.replace(/\s+/g, ' '), r, clipped: last ? last.bottom > r.bottom + 0.5 : false }
      })
      const boxCollisions = []
      for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
          if (boxes[i].r.right > boxes[j].r.left + 1 && boxes[j].r.right > boxes[i].r.left + 1 && boxes[i].r.bottom > boxes[j].r.top + 1 && boxes[j].r.bottom > boxes[i].r.top + 1) {
            boxCollisions.push([boxes[i].text, boxes[j].text])
          }
        }
      }
      return { context, legend, cutLabel, timeTexts: times.map(t => t.text), timeCollisions, boxCollisions, boxes: boxes.map(({ r: _r, ...rest }) => rest) }
    })
    assert.match(check.context, /1:00〜17:00 は予約がないため省略/)
    assert.equal(check.cutLabel, '1:00〜17:00 予約なし・省略')
    assert.equal(check.legend, '確定 押さえ・承認待ち 取消・休み 重なり・無断取消 太い縦線＝1時間・細い縦線＝30分')
    assert.ok(check.timeTexts.includes('前日23:00') && check.timeTexts.includes('1:00') && check.timeTexts.includes('17:00') && check.timeTexts.includes('翌3:00'))
    assert.ok(!check.timeTexts.includes('9:00'), '省いた時刻の目盛りは出さない')
    assert.deepEqual(check.timeCollisions, [])
    assert.deepEqual(check.boxCollisions, [])
    assert.ok(check.boxes.every(b => !b.clipped), `縦切れなし：${JSON.stringify(check.boxes)}`)
    const byState = s => check.boxes.find(b => b.state === s)
    assert.equal(byState('closed')?.style, 'dotted', '休みは取消と同じ点線')
    assert.equal(byState('cancelled')?.style, 'dotted', '取消は点線')
    assert.equal(byState('no_show')?.style, 'double', '無断取消は重なりと同じ二重線')
    assert.equal(byState('attention')?.style, 'double', '重なりは二重線')
    await pdf(page, 'board-compressed-all-states-a4-landscape')
  } finally { await browser.close() }
})

test('全件読み直し（loadPrintEntries）がある画面の Cmd+P は PDF に予約表を出さず大きな案内文だけを出し、［印刷］ボタンでは読み直した全件とアレルギーを PDF に出す', async () => {
  const GUIDE = 'この紙には予約を出していません。画面の［印刷］を押すと、全部の予約と最新のアレルギーを読み直して印刷します。'
  const browser = await connectGuardBrowser(), page = await browser.newPage()
  try {
    const base = { kind: 'seats', version: 1, scopeId: 's', source: 'line', dining: null, holdExpiresAt: null }
    const resources = Array.from({ length: 4 }, (_, i) => ({ id: `t${i + 1}`, label: `T${i + 1}`, active: true, capacity: 4 }))
    const all25 = Array.from({ length: 25 }, (_, i) => ({
      ...base,
      id: `r-${i + 1}`,
      startsAt: at('18:00'),
      endsAt: at('20:00'),
      status: 'confirmed',
      customerName: `見本客${i + 1}号`,
      guestCount: 2,
      resourceIds: [`t${(i % 4) + 1}`],
      courseName: '季節コース',
      currentAllergy: i === 24 ? 'くるみ' : i === 0 ? 'えび' : null,
    }))
    const pageOne20 = all25.slice(0, 20)

    await page.emulateMedia({ media: 'screen' })
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.setContent(`<html data-theme="v8"><style>${css}*,*::before,*::after{transition:none!important;animation:none!important}</style><div id="root"></div></html>`)
    await page.evaluate(({ resources, pageOne20, all25 }) => {
      globalThis.fixture = { resources, names: {}, entries: pageOne20, axis: 'list', columns: 'dining', withLoader: true }
      globalThis.loadPrintEntries = () => new Promise(resolve => { globalThis.finishReload = () => resolve(all25) })
    }, { resources, pageOne20, all25 })
    await page.addScriptTag({ content: compiled.outputFiles[0].text })
    await page.getByRole('button', { name: '印刷' }).first().waitFor()

    // 1) 1ページ目20件だけ表示中にそのまま Cmd+P（beforeprint → PDF 出力 → afterprint）
    await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')))
    await page.emulateMedia({ media: 'print' })
    const cmdPFacts = await page.evaluate(() => {
      const root = document.querySelector('[data-reservation-print]')
      const notice = root?.querySelector('[data-print-reload-notice]')
      const style = notice ? getComputedStyle(notice) : null
      return {
        text: root?.innerText.replace(/\s+/g, '').trim() ?? '',
        tables: root?.querySelectorAll('table').length ?? -1,
        fontSizePx: style ? parseFloat(style.fontSize) : 0,
      }
    })
    assert.equal(cmdPFacts.text, GUIDE)
    assert.equal(cmdPFacts.tables, 0, 'Cmd+P の紙には予約の表を出さない')
    assert.ok(cmdPFacts.fontSizePx >= 20, `大きな文字で案内する：${cmdPFacts.fontSizePx}px`)

    const directPdf = await pdf(page, 'board-cmd-p-reload-guide')
    assert.equal(directPdf.pages, 1)
    assert.equal(directPdf.hourGrid, 0)
    assert.equal(directPdf.bookingFrame, 0)
    for (const ch of ['紙', '印', '刷', '読', '直', 'ア', 'レ', 'ル', 'ギ']) {
      assert.ok(directPdf.unicodeChars.includes(ch), `Cmd+P の PDF に案内文の文字「${ch}」が含まれる`)
    }
    assert.ok(!directPdf.unicodeChars.includes('号'), 'Cmd+P の PDF に画面上の部分予約（見本客N号）を出さない')
    assert.ok(!directPdf.unicodeChars.includes('え'), 'Cmd+P の PDF に1ページ目のえびアレルギーを出さない')
    await page.emulateMedia({ media: 'screen' })
    await page.evaluate(() => window.dispatchEvent(new Event('afterprint')))

    // 2) ［印刷］ボタンを押して読み込み中に Cmd+P（beforeprint → PDF → afterprint）したときも途中の行を出さない
    await page.evaluate(() => { window.requestAnimationFrame = () => 0 })
    await page.getByRole('button', { name: '印刷' }).first().click()
    await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')))
    await page.emulateMedia({ media: 'print' })
    const loadingPdf = await pdf(page, 'board-cmd-p-while-loading')
    assert.equal(loadingPdf.pages, 1)
    assert.equal(loadingPdf.bookingFrame, 0)
    assert.ok(!loadingPdf.unicodeChars.includes('号'), '読み込み中の Cmd+P でも途中の行を PDF に出さない')
    for (const ch of ['紙', '印', '刷', '読', '直']) {
      assert.ok(loadingPdf.unicodeChars.includes(ch), `読み込み中の Cmd+P の PDF にも案内文の文字「${ch}」が出る`)
    }
    await page.emulateMedia({ media: 'screen' })
    await page.evaluate(() => window.dispatchEvent(new Event('afterprint')))

    // 3) 読み込みが完了すれば、［印刷］ボタンの紙と PDF には25件目のくるみアレルギーまで出る
    await page.evaluate(() => globalThis.finishReload())
    await page.locator('[data-reservation-print] table').first().waitFor({ state: 'attached' })
    await page.emulateMedia({ media: 'print' })
    const reloadedPdf = await pdf(page, 'board-button-reloaded-25')
    assert.ok(reloadedPdf.unicodeChars.includes('く') && reloadedPdf.unicodeChars.includes('る') && reloadedPdf.unicodeChars.includes('み'), '読み直した25件目のくるみアレルギーが PDF に出る')
    assert.ok(reloadedPdf.unicodeChars.includes('号'), '読み直した予約一覧が PDF に出る')
  } finally { await browser.close() }
})
