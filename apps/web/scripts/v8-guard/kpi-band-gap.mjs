#!/usr/bin/env node
/**
 * 数の帯の上下のすき間（12px）と影・角の切れを、管理画面の全画面で測る。
 *
 *   node apps/web/scripts/v8-guard/kpi-band-gap.mjs <本番形式の出力のURL> <結果.json> [--widths 1152,1440] [--only /tags,/templates]
 *
 * 画面の一覧は、撮影の対応表（scripts/visual-qa/v8-design-map.json の管理画面の url）と、
 * 本番形式の出力（apps/web/out）にある全ページを合わせたもの。API は模擬（mock-local.mjs）で答える。
 * 帯が1本も無い画面は結果に出さない。問題が1件でもあれば終了コード 1。
 */
import { readFileSync, readdirSync, statSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'
import { openPage } from './browser-env.mjs'
import { mockFetch } from './mock-local.mjs'
import scanKpiBandGaps, { scanFolderToolbarAlign, scanPartGaps, scanNameSubAlign } from './kpi-band-gap-browser.mjs'
import { partGapProblems } from './part-gap-rules.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '../../../..')
const [baseUrl, outFile, ...rest] = process.argv.slice(2)
if (!baseUrl || !outFile) { console.error('使い方: kpi-band-gap.mjs <URL> <結果.json> [--widths 1152,1440] [--only a,b]'); process.exit(2) }
const flag = (name) => { const i = rest.indexOf(name); return i >= 0 ? rest[i + 1] : null }
const widths = (flag('--widths') ?? '1152,1440').split(',').map(Number)
const shots = flag('--shots')

function pageRoutes() {
  const urls = new Set()
  const map = JSON.parse(readFileSync(join(repo, 'scripts/visual-qa/v8-design-map.json'), 'utf8'))
  for (const board of Object.values(map.boards)) if (board.url && board.app !== 'liff' && board.url.startsWith('/')) urls.add(board.url)
  const out = join(repo, 'apps/web/out')
  const walk = (dir) => { for (const name of readdirSync(dir)) { const p = join(dir, name); if (statSync(p).isDirectory()) { if (!name.startsWith('_') && name !== 'liff' && name !== 'm') walk(p) } else if (name.endsWith('.html') && !/^(404|500|_)/.test(name)) { const rel = '/' + relative(out, p).replace(/\.html$/, '').replace(/(^|\/)index$/, ''); urls.add(rel === '/' ? '/' : rel.replace(/\/$/, '')) } } }
  try { walk(out) } catch { /* 出力が無ければ対応表だけ */ }
  return [...urls].filter((u) => !/^\/(liff|m)(\/|$)|^\/(login|signup|auth|invite|reset)/.test(u)).sort()
}

const only = flag('--only')
const routes = only ? only.split(',') : pageRoutes()
const browser = await chromium.launch()
const results = []
const queue = routes.flatMap((route) => widths.map((width) => ({ route, width })))
let index = 0
async function worker() {
  while (index < queue.length) {
    const { route, width } = queue[index++]
    let page
    try {
      page = await openPage(browser, { baseUrl, route, width, settleMs: 2000, stable: true, apiFetch: mockFetch })
      if (flag('--inject')) { await page.addStyleTag({ content: readFileSync(flag('--inject'), 'utf8') }); await page.waitForTimeout(200) }
      const bands = await page.evaluate(scanKpiBandGaps, 12)
      const align = await page.evaluate(scanFolderToolbarAlign)
      if (align && Math.abs(align.diff) > 1 && bands[0]) bands[0].problems.push(`左のフォルダの列と右の道具の段の上端が ${align.diff}px ずれ`)
      if (align && bands[0]) bands[0].align = align
      const gaps = await page.evaluate(scanPartGaps)
      const gapProblems = partGapProblems(gaps)
      for (const n of await page.evaluate(scanNameSubAlign)) if (Math.abs(n.diff) > 1) gapProblems.push(`2行目の左端が名前と ${n.diff}px ずれ（「${n.name}」の下「${n.sub}」・丸${n.dot ? 'あり' : 'なし'}）`)
      if (bands.length || gaps.length) {
        results.push({ route, width, bands, gaps, gapProblems })
        if (shots && (bands.some((b) => b.problems.length) || gapProblems.length)) { mkdirSync(shots, { recursive: true }); await page.screenshot({ path: join(shots, `${route.replace(/[^a-z0-9]+/gi, '_')}-${width}.png`) }) }
      }
    } catch (error) {
      results.push({ route, width, error: String(error).slice(0, 200) })
    } finally { await page?.close() }
  }
}
await Promise.all(Array.from({ length: Number(flag('--jobs') ?? 4) }, worker))
await browser.close()
results.sort((a, b) => a.route.localeCompare(b.route) || a.width - b.width)
writeFileSync(outFile, JSON.stringify({ routes: routes.length, widths, results }, null, 1))
const bad = results.filter((r) => r.bands?.some((b) => b.problems.length) || r.gapProblems?.length)
console.log(`画面 ${routes.length}・帯のある画面×幅 ${results.filter((r) => r.bands?.length).length}・問題 ${bad.length}・開けない ${results.filter((r) => r.error).length}`)
for (const r of bad) for (const g of r.gapProblems ?? []) console.log(`${r.width} ${r.route}: ${g}`)
for (const r of bad) for (const b of r.bands) if (b.problems.length) console.log(`${r.width} ${r.route}: ${b.problems.join('・')}（下=${b.below ?? '—'} 上=${b.above ?? '—'}${b.clipped ? ` 切る親=${b.clipped.by}` : ''}）`)
process.exit(bad.length ? 1 : 0)
