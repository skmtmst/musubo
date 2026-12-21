import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { connectGuardBrowser } from './browser-session.mjs'

const require = createRequire(new URL('../../package.json', import.meta.url))
const requireFromVitest = createRequire(require.resolve('vitest/package.json'))
const { build } = createRequire(requireFromVitest.resolve('vite'))('esbuild')

async function compileMeasurementFixture() {
  const { compileUiStyles } = await import('./compile-ui-styles.mjs')
  const root = fileURLToPath(new URL('../..', import.meta.url))
  const sheets = []
  const compiled = await build({
    stdin: {
      resolveDir: root,
      loader: 'tsx',
      contents: `
import React, { useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import dataStyles from './src/components/shared/data-table.module.css'
import TagOverflow from './src/components/shared/tag-overflow'
import TagPill from './src/components/shared/tag-pill'
import { KpiValueMotionProvider } from './src/components/shared/kpi-value-motion'
import KpiCard from './src/components/shared/kpi-card'
import { useListRowDensity } from './src/components/shared/use-list-row-density'

function Fixture() {
  const [reverse, setReverse] = useState(false)
  const [col, setCol] = useState(180)
  const [busyHidden, setBusyHidden] = useState(false)
  const densityRef = useRef<HTMLDivElement>(null)
  useListRowDensity(densityRef)

  Object.assign(window, {
    setFixtureReverse: setReverse,
    setFixtureCol: setCol,
    setFixtureBusyHidden: setBusyHidden,
  })

  const renderTags = (rowIndex: number) => {
    const names = rowIndex === 0 && reverse
      ? ['見本 丙丙', '見本 乙乙', '見本 甲甲']
      : ['見本 甲甲', '見本 乙乙', '見本 丙丙']
    return (
      <TagOverflow>
        {names.map((name) => <TagPill key={name} name={name} size="sm" />)}
      </TagOverflow>
    )
  }

  return (
    <main style={{ padding: 24 }}>
      <table id="tags-table">
        <tbody>
          {[300, 100].map((boxWidth, rowIndex) => (
            <tr key={rowIndex}>
              <td>
                <div style={{ width: boxWidth }}>{renderTags(rowIndex)}</div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <section data-list-skeleton="" style={{ marginTop: 24 }}>
        <div ref={densityRef} style={{ width: 420 }}>
          <table className={dataStyles.table} id="density-table" style={{ width: '100%', tableLayout: 'fixed' }}>
            <tbody>
              <tr>
                <td style={{ width: col }}>見本 一</td>
                <td>見本 二</td>
              </tr>
              <tr>
                <td>見本 三</td>
                <td style={{ whiteSpace: 'normal', fontSize: 14, lineHeight: '20px' }}>見本 あいうえお</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section aria-busy="true" style={{ display: busyHidden ? 'none' : 'block', marginTop: 24 }}>
        見本 読み込み
      </section>
      <div id="kpi-readiness">
        <KpiValueMotionProvider scope="fixture:today">
          <KpiCard title="見本 数値" value={busyHidden ? 1235 : 1234} />
        </KpiValueMotionProvider>
        {busyHidden ? <span>見本 完了</span> : null}
      </div>
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<Fixture />)
`,
    },
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'iife',
    jsx: 'automatic',
    tsconfig: `${root}/tsconfig.json`,
    define: { 'process.env': '{}', 'process.env.NODE_ENV': '"production"' },
    plugins: [{
      name: 'measurement-fixture',
      setup(b) {
        b.onResolve({ filter: /^next\/navigation$/ }, () => ({ path: 'navigation', namespace: 'fixture' }))
        b.onResolve({ filter: /^next\/link$|^@\/components\/shared\/list-navigation$/ }, () => ({ path: 'link', namespace: 'fixture' }))
        b.onLoad({ filter: /.*/, namespace: 'fixture' }, (args) => ({
          contents: args.path === 'navigation'
            ? 'export const useRouter=()=>({push(){},replace(){},prefetch(){}});export const usePathname=()=>"/fixture";export const useSearchParams=()=>new URLSearchParams();'
            : 'import React from "react";export default function Link(p){return React.createElement("a",p)}',
          resolveDir: root,
        }))
        b.onLoad({ filter: /\.module\.css$/ }, (args) => {
          const prefix = `measure_${sheets.length}_`
          const names = {}
          const css = readFileSync(args.path, 'utf8').replace(/\.([A-Za-z][\w-]*)/g, (_, name) => {
            names[name] = prefix + name
            return `.${names[name]}`
          })
          sheets.push(css.replaceAll(':global(', ':is('))
          return { contents: `export default ${JSON.stringify(names)}`, loader: 'js' }
        })
        b.onLoad({ filter: /\.css$/ }, ({ path }) => {
          sheets.push(readFileSync(path, 'utf8'))
          return { contents: '', loader: 'js' }
        })
      },
    }],
  })
  return {
    js: compiled.outputFiles[0].text,
    css: [await compileUiStyles(`${root}/src/app/globals.css`), await compileUiStyles(`${root}/src/app/polish.css`), ...sheets].join('\n'),
  }
}

const nextFrames = (page) => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))

test('実ブラウザで同じ列の異なる内側幅のタグ判定・外幅一定での列幅変更による行高更新・CSS非表示後の初回数値演出を保つ', async () => {
  const fixture = await compileMeasurementFixture()
  const browser = await connectGuardBrowser()
  try {
    for (const withResizeObserver of [true, false]) {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
      try {
        await page.setContent(`<!doctype html><html data-theme="v8" lang="ja"><head><meta charset="utf-8"><style>${fixture.css}</style></head><body><div id="root"></div></body></html>`)
        await page.evaluate(() => {
          window.__measurementResizeErrors = []
          window.addEventListener('error', event => {
            if (event.message.includes('ResizeObserver loop')) window.__measurementResizeErrors.push(event.message)
          })
        })
        if (!withResizeObserver) {
          await page.evaluate(() => { delete window.ResizeObserver })
        }
        await page.addScriptTag({ content: fixture.js })
        await page.locator('#tags-table [data-tag-overflow]').first().waitFor()
        await nextFrames(page)
        assert.deepEqual(await page.evaluate(() => window.__measurementResizeErrors), [], '読み込み中の要素を再監視して循環通知を出さない')

        const readTagHosts = () => page.locator('#tags-table [data-tag-overflow]').evaluateAll((hosts) =>
          hosts.map((host) => ({
            width: host.clientWidth,
            shown: host.querySelectorAll(':scope > span:not([aria-hidden])').length,
            more: host.querySelector(':scope > button:not([aria-hidden])')?.textContent ?? null,
          })),
        )

        const initialTags = await readTagHosts()
        assert.deepEqual(initialTags, [
          { width: 300, shown: 3, more: null },
          { width: 100, shown: 1, more: '+2' },
        ], `ResizeObserver=${withResizeObserver} initial`)

        await page.evaluate(() => window.setFixtureReverse(true))
        await nextFrames(page)
        const swappedTags = await readTagHosts()
        assert.deepEqual(swappedTags, [
          { width: 300, shown: 3, more: null },
          { width: 100, shown: 1, more: '+2' },
        ], `ResizeObserver=${withResizeObserver} swapped`)

        if (withResizeObserver) {
          const readDensityRows = () => page.locator('#density-table tr').evaluateAll((rows) =>
            rows.map((row) => ({
              lines: row.getAttribute('data-list-content-lines'),
              height: Math.round(row.getBoundingClientRect().height),
              widths: [...row.children].map((cell) => Math.round(cell.getBoundingClientRect().width)),
            })),
          )
          const initialDensity = await readDensityRows()
          assert.equal(initialDensity[1].lines, '1')
          assert.equal(initialDensity[1].height, 52)
          assert.deepEqual(initialDensity[1].widths, [180, 240])

          await page.evaluate(() => window.setFixtureCol(300))
          await nextFrames(page)
          const changedDensity = await readDensityRows()
          const tableWidth = await page.locator('#density-table').evaluate((el) => Math.round(el.getBoundingClientRect().width))
          assert.equal(tableWidth, 420)
          assert.deepEqual(changedDensity[1].widths, [300, 120])
          assert.equal(changedDensity[1].lines, '2')
          assert.equal(changedDensity[1].height, 60)

          assert.equal(await page.locator('#kpi-readiness [data-kpi-roll]').count(), 0)
          await page.evaluate(() => window.setFixtureBusyHidden(true))
          await page.waitForTimeout(60)
          assert.equal(await page.locator('#kpi-readiness [data-kpi-number]').textContent(), '1,235')
          assert.equal(await page.locator('#kpi-readiness [data-kpi-roll]').count(), 1)
        }
      } finally {
        await page.close()
      }
    }
  } finally {
    await browser.close()
  }
})
