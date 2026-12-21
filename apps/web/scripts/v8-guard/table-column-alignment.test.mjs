import { test } from 'node:test'
import assert from 'node:assert/strict'
import scan from './table-column-alignment-browser.mjs'

function measure(rects) {
  const originalDocument = globalThis.document, originalStyle = globalThis.getComputedStyle
  const cells = rects.map((rect, i) => ({
    textContent: ['今の値', '移したあと', '人数'][i], colSpan: 1, rowSpan: 1,
    closest: () => null, getBoundingClientRect: () => ({ width: 100, height: 40, ...rect }),
  }))
  const row = { children: cells, cells, textContent: '今の値 移したあと 人数' }
  const table = { rows: [row], getAttribute: () => '値の移り方の見本',
    querySelectorAll: () => [row], closest: () => null,
    getBoundingClientRect: () => ({ width: 400, height: 80 }),
  }
  globalThis.document = { querySelectorAll: () => [table] }
  globalThis.getComputedStyle = () => ({ visibility: 'visible' })
  try { return scan() } finally {
    globalThis.document = originalDocument; globalThis.getComputedStyle = originalStyle
  }
}

test('同じ行の横3列は通す', () => {
  const result = measure([0, 100, 200].map(left => ({ left, right: left + 100, top: 0, bottom: 40 })))
  assert.equal(result.findings.length, 0)
  assert.equal(result.coverage[0].rows, 1)
})

test('recordsのように縦に積まれた3列を検出する', () => {
  const result = measure([0, 40, 80].map(top => ({ left: 0, right: 100, top, bottom: top + 40 })))
  assert.equal(result.findings.length, 1)
  assert.equal(result.findings[0].kind, 'table-columns-stacked')
})

test('セルの文字が複数行でも同じ行の範囲が重なれば通す', () => {
  const result = measure([
    { left: 0, right: 100, top: 0, bottom: 60 },
    { left: 100, right: 200, top: 10, bottom: 50 },
    { left: 200, right: 300, top: 20, bottom: 40 },
  ])
  assert.equal(result.findings.length, 0)
})

test('同じ高さでも列が重なる場合は検出する', () => {
  const result = measure([0, 50, 200].map(left => ({ left, right: left + 100, top: 0, bottom: 40 })))
  assert.equal(result.findings.length, 1)
})

for (const width of [1152, 1440]) test(`共通情報の中身と状態は期限が入る幅を保ち、状態だけを狭めた故障を検出する ${width}`, async () => {
  const { templatePage } = await import('./templates-lane-helper.mjs')
  const { mkdir, writeFile } = await import('node:fs/promises')
  const { browser, page } = await templatePage('/contents/vars', width)
  try {
    const value = page.getByRole('columnheader', { name: '中身', exact: true })
    const state = page.getByRole('columnheader', { name: '状態', exact: true })
    const usage = page.getByRole('columnheader', { name: '使っている所', exact: true })
    await state.waitFor()
    const measure = async () => ({
      value: (await value.boundingBox()).width,
      state: (await state.boundingBox()).width,
      usage: await usage.count() ? (await usage.boundingBox()).width : null,
      overflow: await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
    })
    const assertWidths = measured => {
      assert.ok(Math.abs(measured.value - 186) < 1, `中身: ${JSON.stringify(measured)}`)
      assert.ok(Math.abs(measured.state - 186) < 1, `状態: ${JSON.stringify(measured)}`)
      if (width === 1440) assert.ok(measured.usage !== null, '広い画面には使用先も出す')
      if (measured.usage !== null) assert.ok(Math.abs(measured.usage - 106) < 1, `使用先: ${JSON.stringify(measured)}`)
      assert.ok(measured.overflow <= 0, 'ページを横にはみ出させない')
    }
    const initial = await measure()
    assertWidths(initial)
    const previous = await state.evaluate(cell => {
      const column = cell.closest('table').querySelectorAll('col')[cell.cellIndex]
      const saved = column.getAttribute('style')
      column.style.setProperty('width', '96px', 'important')
      return saved
    })
    const broken = await measure()
    assert.throws(() => assertWidths(broken), /状態/, '旧幅へ戻すと同じ寸法検査が赤になる')
    await state.evaluate((cell, saved) => {
      const column = cell.closest('table').querySelectorAll('col')[cell.cellIndex]
      if (saved === null) column.removeAttribute('style')
      else column.setAttribute('style', saved)
    }, previous)
    const restored = await measure()
    assertWidths(restored)
    const out = process.env.V8_GUARD_ARTIFACT_DIR
    if (out) {
      await mkdir(out, { recursive: true })
      await writeFile(`${out}/common-var-columns-${width}.json`, JSON.stringify({ initial, broken, brokenRejected: true, restored }, null, 2))
      await page.screenshot({ path: `${out}/common-var-columns-${width}.png`, fullPage: true })
    }
  } finally { await page.close(); await browser.close() }
})
