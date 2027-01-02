import { fileURLToPath } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { connectGuardBrowser } from './browser-session.mjs'
import { compileUiStyles } from './compile-ui-styles.mjs'

const require = createRequire(import.meta.url)
const fromVitest = createRequire(require.resolve('vitest/package.json'))
const { build } = createRequire(fromVitest.resolve('vite'))('esbuild')
const webRoot = fileURLToPath(new URL('../..', import.meta.url))
const sheets = []
const compiled = await build({
  stdin: { resolveDir: webRoot, loader: 'tsx', contents: `
import React from 'react';import {createRoot} from 'react-dom/client';
import {StyleAnalyticsView} from './src/v8/style-dashboard/analytics';
import {checkoutAnalytics} from './src/v8/style-dashboard/analytics-checkout';
import {dailyAnalyticsSeries} from './src/v8/style-dashboard/analytics-daily';
import {ViewDrawer} from './src/v8/style-dashboard/settings-panels';
const noop=()=>{},metric=value=>({value,status:'available',unit:'件',formula:''});
const counts=max=>({tab:'reservations',tabs:[{id:'reservations',label:'予約'}],cards:[],side:[],table:null,chart:dailyAnalyticsSeries('restaurant',{current:[0,max].map((v,i)=>({date:'2026-12-0'+(i+1),metrics:{bookings:metric(v)}}))})});
const money=checkoutAnalytics({daily:[{date:'2026-12-01',total:1234567}]},[{id:'checkout',label:'お会計'}]);
function Fixture(){const mode=globalThis.fixtureMode;return <main>{mode==='drawer'
 ?<ViewDrawer open layout={{base:'教室・レッスン',changed:12,version:1,cards:[],metricIds:[],metricsCustomized:true}} industry="lesson" busy={false} onClose={noop} onSave={noop} onReset={noop} onChangeStyle={noop}/>
 :<StyleAnalyticsView data={mode==='money'?money:counts(mode)} error={false} onTab={noop} onRetry={noop} onRowOpen={noop}/>}</main>}
createRoot(document.getElementById('root')).render(<Fixture/>);
` },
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
async function open(browser, width, mode) {
  const page = await browser.newPage({ viewport: { width, height: 1000 } })
  await page.setContent(`<html data-theme="v8"><style>${css}*{transition:none!important;animation:none!important}</style><div id="root"></div></html>`)
  await page.evaluate(value => { globalThis.fixtureMode = value }, mode)
  await page.addScriptTag({ content: compiled.outputFiles[0].text })
  return page
}
/* 目盛りの文字の真ん中・横の線・棒の先を、どれもグラフの下端からの割合で測る。 */
const scale = () => {
  const plot = document.querySelector('[class*="pairPlot"]'), box = plot.getBoundingClientRect(), legend = document.querySelector('[class*="calLegend"]').getBoundingClientRect()
  const text = element => { const range = document.createRange(); range.selectNodeContents(element); return range.getBoundingClientRect() }
  const labels = [...document.querySelectorAll('[class*="pairTicks"] span')].map(element => ({ value: Number(element.textContent.replace(/[¥,]/g, '')), box: text(element) }))
  return {
    labels: labels.map(label => ({ value: label.value, top: label.box.top, bottom: label.box.bottom, right: label.box.right, at: (box.bottom - label.box.top - label.box.height / 2) / box.height })),
    line: parseFloat(getComputedStyle(plot).backgroundSize.split(' ')[1]) / 100,
    bar: Math.max(...[...plot.querySelectorAll('i')].map(element => element.getBoundingClientRect().height / box.height)),
    plotLeft: box.left, legendBottom: legend.bottom,
  }
}
for (const width of [1152, 1440]) test(`目盛りの数は線と棒の高さに合い、文字どうしも重ならない ${width}`, async () => {
  const browser = await connectGuardBrowser()
  try {
    for (const mode of [0, 1, 2, 3, 5, 7, 10, 101, 'money']) {
      const page = await open(browser, width, mode), facts = await page.evaluate(scale), note = `${mode} ${JSON.stringify(facts)}`, top = facts.labels[0].value, most = mode === 'money' ? 1234567 : mode
      facts.labels.forEach((label, index) => {
        assert.ok(Number.isInteger(label.value), note)
        assert.ok(Math.abs(label.at - label.value / top) < 0.01, note)
        assert.ok(Math.abs(1 - index * facts.line - label.value / top) < 0.01, note)
        assert.ok(label.right <= facts.plotLeft, note)
        if (index) assert.ok(label.top > facts.labels[index - 1].bottom && label.value < facts.labels[index - 1].value, note)
      })
      assert.ok(Math.abs(facts.bar - most / top) < 0.01, note)
      assert.ok(facts.labels[0].top >= facts.legendBottom, note)
      await page.close()
    }
  } finally { await browser.close() }
})
for (const width of [1152, 1372, 1440]) test(`「表示を変える」の変えた数の文は全部読め、ボタンに重ならない ${width}`, async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await open(browser, width, 'drawer')
    await page.getByRole('button', { name: '型に戻す' }).waitFor()
    const facts = await page.evaluate(() => {
      const row = document.querySelector('[class*="drawerBase"]'), line = [...row.querySelectorAll('span')].find(element => element.children.length === 0 && /か所を変えています$/.test(element.textContent)), range = document.createRange()
      range.selectNodeContents(line); const text = range.getBoundingClientRect(), outer = row.getBoundingClientRect()
      const title = document.createRange(); title.selectNodeContents(row.querySelector('strong'))
      return { text, outer, titleLines: new Set([...title.getClientRects()].map(rect => rect.top)).size, buttons: [...row.querySelectorAll('button')].map(element => element.getBoundingClientRect()) }
    }), note = JSON.stringify(facts)
    assert.equal(facts.buttons.length, 2)
    assert.equal(facts.titleLines, 1, note)
    for (const button of facts.buttons) {
      assert.ok(facts.text.right <= button.left || facts.text.left >= button.right || facts.text.bottom <= button.top || facts.text.top >= button.bottom, note)
      assert.ok(button.right <= facts.outer.right && button.top === facts.buttons[0].top, note)
    }
    assert.ok(facts.text.right <= facts.outer.right, note)
  } finally { await browser.close() }
})
