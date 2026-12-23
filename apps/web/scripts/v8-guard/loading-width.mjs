#!/usr/bin/env node
/**
 * 全画面を「読み込み中」で止めて、読み込み中の表示の幅と左右の端を測る（1152・1440）。
 *
 *   node apps/web/scripts/v8-guard/loading-width.mjs <本番形式の出力のURL> <結果.json> [--widths 1152,1440] [--only a,b] [--shots 写真のフォルダ] [--delay 1500]
 *
 * 画面を切り替えた時と同じにするため、友だちの一覧を普通に開いてから、それ以降のデータの取得を遅らせて（--delay ミリ秒・既定1500）、
 * 画面の中の移動（Next の router.push）で各画面へ移る。帯の見張り（kpi-band-gap.mjs）と同じ画面の一覧を使う。
 */
import { readFileSync, readdirSync, statSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'
import { openPage } from './browser-env.mjs'
import { mockFetch } from './mock-local.mjs'
import scanLoadingWidth from './loading-width-browser.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '../../../..')
const [baseUrl, outFile, ...rest] = process.argv.slice(2)
if (!baseUrl || !outFile) { console.error('使い方: loading-width.mjs <URL> <結果.json> [--widths 1152,1440] [--only a,b] [--shots dir]'); process.exit(2) }
const flag = (name) => { const i = rest.indexOf(name); return i >= 0 ? rest[i + 1] : null }
const widths = (flag('--widths') ?? '1152,1440').split(',').map(Number)
const shots = flag('--shots')
const delay = Number(flag('--delay') ?? 1500)

export function pageRoutes() {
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
try {
  for (const width of widths) {
    let hold = false
    // 返さずに止めると、画面の前の段（権限・機能の確認）で止まり画面そのものの読み込み中が出ない画面がある。
    // 一つずつ遅らせて返し、前の段と画面の段の両方の読み込み中を何度かに分けて測る。
    const apiFetch = async (method, path) => { if (hold) await new Promise((done) => setTimeout(done, delay)); return mockFetch(method, path) }
    let page = null
    const fresh = async () => { await page?.close().catch(() => {}); hold = false; page = await openPage(browser, { baseUrl, route: '/friends', width, height: 1000, settleMs: 2000, stable: true, apiFetch }); hold = true }
    await fresh()
    for (const route of routes) {
      try {
        let shot = false
        const visit = async () => {
          await page.evaluate((r) => window.next.router.push(r), route)
          const seen = new Map()
          let measured = false
          for (const wait of [700, delay * 0.6, delay, delay]) {
            await page.waitForTimeout(wait)
            const scan = await page.evaluate(scanLoadingWidth)
            measured ||= scan.measured
            for (const item of scan.items) seen.set(`${item.left}/${item.right}/${item.parent}`, item)
            // 写真は問題が見えたその時に撮る（読み込みが済むと消えるため）。
            if (shots && !shot && scan.items.some((i) => i.problems.length)) { mkdirSync(shots, { recursive: true }); await page.screenshot({ path: join(shots, `${route.replace(/[^a-z0-9]+/gi, '_')}-${width}.png`) }); shot = true }
          }
          return { measured, items: [...seen.values()] }
        }
        // 前の画面の止めたままの移動が残ると次の移動が効かないことがある。友だちの一覧から開き直してもう一度だけ測る。
        let result = await visit().catch(async () => { await fresh(); return visit() })
        if (!result.measured) { await fresh(); result = await visit() }
        const bad = result.items.filter((i) => i.problems.length)
        results.push({ route, width, ...result })
      } catch (error) {
        results.push({ route, width, error: String(error).slice(0, 200) })
        await fresh()
      }
    }
    await page.close()
  }
} finally { await browser.close() }
writeFileSync(outFile, JSON.stringify({ routes: routes.length, widths, results }, null, 1))
const bad = results.filter((r) => r.items?.some((i) => i.problems.length))
console.log(`画面 ${routes.length}・読み込み中を測れた 画面×幅 ${results.filter((r) => r.items?.length).length}・問題 ${bad.length}・開けない ${results.filter((r) => r.error).length}`)
for (const r of bad) for (const i of r.items) if (i.problems.length) console.log(`${r.width} ${r.route}: ${i.problems.join('・')}（親 ${i.parent}）`)
process.exit(bad.length ? 1 : 0)
