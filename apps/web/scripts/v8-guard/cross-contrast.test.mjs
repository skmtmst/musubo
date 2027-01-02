import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'
import { compileUiStyles } from './compile-ui-styles.mjs'
import { heatmapLevel } from '../../src/components/shared/heatmap-level.ts'

const globalsPath = fileURLToPath(new URL('../../src/app/globals.css', import.meta.url))
const screen = readFileSync(new URL('../../src/components/shared/heatmap-table.module.css', import.meta.url), 'utf8').replace(/:global\(([^)]+)\)/g, '$1')

test('クロス分析の全濃度は通常・選択・ホバー・キーボード焦点で4.5:1以上', async () => {
  const browser = await chromium.launch()
  const records = []
  const globals = await compileUiStyles(globalsPath)
  try {
    const page = await browser.newPage({ viewport: { width: 1152, height: 900 } })
    await page.setContent(`<html data-theme="v8"><style>${globals}\n${screen}</style><style>button { transition-duration: 0s !important; animation: none !important; }</style><main style="background:var(--color-canvas)"></main>`)
    const fixtures = Array.from({ length: 101 }, (_, value) => ({ value, level: heatmapLevel(value, 100) }))
    await page.evaluate(fixtures => {
      const main = document.querySelector('main')
      for (const cell of fixtures) {
        const button = document.createElement('button')
        button.className = 'cell'
        button.dataset.size = 'compact'
        button.dataset.level = String(cell.level)
        button.dataset.part = 'heatmap-cell'
        button.dataset.value = String(cell.value)
        if (cell.value === 0) button.disabled = true
        button.setAttribute('aria-pressed', 'false')
        button.textContent = String(cell.value)
        main.appendChild(button)
      }
    }, fixtures)
    const box = await page.locator('[data-value="50"]').evaluate(el => ({ height: el.getBoundingClientRect().height, expected: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--tpl-an-grid-cell-h')) }))
    assert.equal(box.height, box.expected, '低いマスの高さが全体の決まりに負けていない')
    const measure = async (value, state) => {
      const result = await page.locator(`[data-value="${value}"]`).evaluate(el => {
        const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d')
        canvas.width = canvas.height = 1
        const rgba = css => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = css; ctx.fillRect(0, 0, 1, 1); return [...ctx.getImageData(0, 0, 1, 1).data].map((n, i) => i === 3 ? n / 255 : n) }
        const over = (a, b) => a.slice(0, 3).map((n, i) => n * a[3] + b[i] * (1 - a[3]))
        const lum = a => a.map(n => { n /= 255; return n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4 }).reduce((n, v, i) => n + v * [.2126, .7152, .0722][i], 0)
        const ancestors = []; for (let p = el.parentElement; p; p = p.parentElement) ancestors.unshift(p)
        let backdrop = [255, 255, 255]
        for (const p of ancestors) backdrop = over(rgba(getComputedStyle(p).backgroundColor), backdrop)
        const css = getComputedStyle(el)
        let background = over(rgba(css.backgroundColor), backdrop)
        const overlay = css.backgroundImage.match(/(?:rgba?\([^)]+\)|color\([^)]+\))/)?.[0]
        if (overlay) background = over(rgba(overlay), background)
        let foreground = over(rgba(css.color), background)
        const opacity = Number(css.opacity)
        foreground = over([...foreground, opacity], backdrop)
        background = over([...background, opacity], backdrop)
        const light = Math.max(lum(background), lum(foreground)), dark = Math.min(lum(background), lum(foreground))
        return { ratio: (light + .05) / (dark + .05), foreground, background, cssColor: css.color, cssBackground: css.backgroundColor, opacity, focusVisible: el.matches(':focus-visible') }
      })
      records.push({ value, state, ...result })
    }
    for (const selected of [false, true]) {
      await page.locator('button').evaluateAll((buttons, selected) => buttons.forEach(el => el.setAttribute('aria-pressed', String(selected))), selected)
      for (const value of fixtures.map(cell => cell.value)) {
        const cell = page.locator(`[data-value="${value}"]`)
        await page.mouse.move(1151, 899)
        await measure(value, selected ? 'selected' : 'normal')
        if (!value) continue
        await cell.hover()
        await measure(value, selected ? 'selected-hover' : 'hover')
        await page.mouse.move(1151, 899)
        await page.keyboard.press('Tab')
        await cell.focus()
        await measure(value, selected ? 'selected-focus' : 'focus')
        await cell.evaluate(el => el.blur())
      }
    }
    if (process.env.CROSS_CONTRAST_OUTPUT) writeFileSync(process.env.CROSS_CONTRAST_OUTPUT, JSON.stringify(records, null, 2))
    const bad = records.filter(row => row.ratio < 4.5 || (row.state.endsWith('focus') && !row.focusVisible))
    assert.deepEqual(bad.map(({ value, state, ratio }) => ({ value, state, ratio })), [])
  } finally { await browser.close() }
})
