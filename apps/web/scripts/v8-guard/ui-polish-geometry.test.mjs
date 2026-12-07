import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { connectGuardBrowser } from './browser-session.mjs'

const web = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8').replace(/:global\(([^)]+)\)/g, '$1')
const globals = web('src/app/globals.css')
const css = (name) => web(`src/components/shared/${name}.module.css`)

test('expandable複数行入力は入力済みでも普段1行に収まり、ホバー・フォーカス中だけ広がって離れると1行に戻る', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } })
    await page.setContent(`<html><style>${globals}\n${css('text-field')}\n*{box-sizing:border-box}</style><body style="padding:24px"><div style="width:260px"><span class="expandableWrap" data-expandable-wrap=""><textarea class="field multi multiExpandable" data-expandable="" data-has-preview="" rows="1" title="1行目のとても長い社内メモで枠からはみ出す内容&#10;2行目のメモ" placeholder="友だちには表示されません">1行目のとても長い社内メモで枠からはみ出す内容\n2行目のメモ</textarea><span class="expandablePreview" data-expandable-preview="" aria-hidden="true">1行目のとても長い社内メモで枠からはみ出す内容…</span></span></div></body></html>`)
    const area = page.locator('textarea')
    const preview = page.locator('[data-expandable-preview]')
    const height = () => area.evaluate(el => el.getBoundingClientRect().height)
    assert.ok(await height() <= 40, `入力済み・未操作で1行に収まっていない: ${await height()}`)
    const previewStyle = await preview.evaluate(el => {
      const s = getComputedStyle(el)
      return { display: s.display, textOverflow: s.textOverflow, whiteSpace: s.whiteSpace, overflow: s.overflow }
    })
    assert.equal(previewStyle.display, 'block')
    assert.equal(previewStyle.textOverflow, 'ellipsis')
    assert.equal(previewStyle.whiteSpace, 'nowrap')

    await area.hover()
    await page.waitForTimeout(180)
    assert.ok(await height() >= 110, `ホバーで広がっていない: ${await height()}`)
    assert.equal(await preview.evaluate(el => getComputedStyle(el).display), 'none')

    await page.mouse.move(0, 0)
    await page.waitForTimeout(180)
    assert.ok(await height() <= 40, `ホバー解除で1行に戻らない: ${await height()}`)
    assert.equal(await preview.evaluate(el => getComputedStyle(el).display), 'block')

    await area.focus()
    await page.waitForTimeout(180)
    assert.ok(await height() >= 110, `フォーカスで広がっていない: ${await height()}`)

    await area.evaluate(el => { el.blur() })
    await page.mouse.move(0, 0)
    await page.waitForTimeout(180)
    assert.ok(await height() <= 40, `入力済みでフォーカス解除後に1行へ戻らない: ${await height()}`)
  } finally { await browser.close() }
})

test('面選択の画像高さは右の6行一覧の高さにそろう', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } })
    const rows = ['A', 'B', 'C', 'D', 'E', 'F'].map((letter, idx) => `<li><button type="button" class="row"${idx === 1 ? ' data-selected=""' : ''}><span class="letter">${letter}</span><span class="name">面${letter}</span><span class="unset">未設定</span></button></li>`).join('')
    await page.setContent(`<html><style>${globals}\n${css('tap-area-editor')}\n*{box-sizing:border-box}</style><body style="padding:24px"><div class="root" style="width:820px"><section class="plain"><div class="body"><div class="canvas" data-tap-area-canvas="image"><div class="image" style="aspect-ratio:1"></div></div><ul class="list">${rows}</ul></div></section></div></body></html>`)
    const metrics = await page.evaluate(() => ({
      image: document.querySelector('.image').getBoundingClientRect().height,
      list: document.querySelector('.list').getBoundingClientRect().height,
    }))
    assert.ok(Math.abs(metrics.image - metrics.list) <= 2, `画像の高さが6行一覧とずれている: ${JSON.stringify(metrics)}`)
  } finally { await browser.close() }
})

test('道具の段のスイッチは共通スイッチと同じ軌道寸法と角丸を保つ', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } })
    await page.setContent(`<html><style>${globals}\n${css('toggle')}\n*{box-sizing:border-box}</style><body style="padding:24px;display:flex;gap:16px;align-items:center"><button type="button" role="switch" class="toggle" id="std" aria-checked="false"></button><button type="button" role="switch" class="toggle" id="tb" data-size="toolbar" aria-checked="false"></button></body></html>`)
    const metrics = await page.evaluate(() => {
      const read = (id) => {
        const el = document.getElementById(id)
        const rect = el.getBoundingClientRect()
        const style = getComputedStyle(el)
        return { width: rect.width, height: rect.height, borderTop: style.borderTopWidth, borderBottom: style.borderBottomWidth }
      }
      return { std: read('std'), tb: read('tb') }
    })
    assert.deepEqual(metrics.tb, metrics.std)
  } finally { await browser.close() }
})

test('上段の印がある選択カードは印の行の上に余計な上余白を作らない', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } })
    await page.setContent(`<html><style>${globals}\n${css('radio-card')}\n*{box-sizing:border-box}</style><body style="padding:24px"><div style="width:240px"><label class="card" data-top-icon="" data-content-placement="below-indicator"><span class="topIcon"><svg width="16" height="16"></svg></span><input type="radio" class="radio" checked /><span class="body"><strong class="title">1行テキスト</strong><small class="note">名前・番号など</small></span></label></div></body></html>`)
    const metrics = await page.evaluate(() => {
      const card = document.querySelector('.card').getBoundingClientRect()
      const icon = document.querySelector('.topIcon').getBoundingClientRect()
      const radio = document.querySelector('.radio').getBoundingClientRect()
      return { iconTopOffset: icon.top - card.top, radioTopOffset: radio.top - card.top }
    })
    assert.ok(Math.abs(metrics.iconTopOffset - metrics.radioTopOffset) <= 2, `印が右上の丸より下の段に落ちている: ${JSON.stringify(metrics)}`)
  } finally { await browser.close() }
})

test('絞り込み札（FilterChip）はアイコンと文字が上下左右とも中央にそろう', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } })
    const chipCss = web('src/components/shared/filter-chip.css')
    await page.setContent(`
      <html>
        <style>${globals}\n${chipCss}\n*{box-sizing:border-box}</style>
        <body style="padding:24px;display:flex;gap:12px;align-items:center">
          <button id="with-icon" type="button" class="v6-filter-chip" aria-pressed="false" style="min-width:160px">
            <span class="v6-filter-chip__icon" aria-hidden="true"><svg viewBox="0 0 24 24" width="14" height="14"><rect x="2" y="2" width="20" height="20"/></svg></span>
            差し込みあり
          </button>
          <button id="selected-chip" type="button" class="v6-filter-chip" aria-pressed="true" style="min-width:160px">
            <svg class="v6-filter-chip__icon" viewBox="0 0 24 24" width="14" height="14"><path d="M4 12l5 5L20 6"/></svg>
            差し込みあり
          </button>
          <button id="text-only" type="button" class="v6-filter-chip" aria-pressed="false" style="min-width:140px">
            使っていない
          </button>
        </body>
      </html>
    `)
    const metrics = await page.evaluate(() => {
      const measure = (id) => {
        const el = document.getElementById(id)
        const box = el.getBoundingClientRect()
        const svg = el.querySelector('svg')
        const svgRect = svg ? svg.getBoundingClientRect() : null
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
        let textRect = null
        while (walker.nextNode()) {
          const node = walker.currentNode
          if (!node.textContent || !node.textContent.trim()) continue
          const range = document.createRange()
          range.selectNodeContents(node)
          textRect = range.getBoundingClientRect()
          break
        }
        const left = svgRect ? Math.min(svgRect.left, textRect.left) : textRect.left
        const right = svgRect ? Math.max(svgRect.right, textRect.right) : textRect.right
        const top = svgRect ? Math.min(svgRect.top, textRect.top) : textRect.top
        const bottom = svgRect ? Math.max(svgRect.bottom, textRect.bottom) : textRect.bottom
        const boxCenterX = box.left + box.width / 2
        const boxCenterY = box.top + box.height / 2
        const contentCenterX = (left + right) / 2
        const contentCenterY = (top + bottom) / 2
        const svgCenterY = svgRect ? svgRect.top + svgRect.height / 2 : null
        const textCenterY = textRect.top + textRect.height / 2
        return {
          dx: Math.round((contentCenterX - boxCenterX) * 100) / 100,
          dy: Math.round((contentCenterY - boxCenterY) * 100) / 100,
          iconTextDy: svgCenterY == null ? 0 : Math.round((svgCenterY - textCenterY) * 100) / 100,
          textDy: Math.round((textCenterY - boxCenterY) * 100) / 100,
          svgDy: svgCenterY == null ? 0 : Math.round((svgCenterY - boxCenterY) * 100) / 100,
        }
      }
      return {
        withIcon: measure('with-icon'),
        selected: measure('selected-chip'),
        textOnly: measure('text-only'),
      }
    })
    for (const [key, m] of Object.entries(metrics)) {
      assert.ok(Math.abs(m.dx) <= 1, `${key} の左右中央がずれている: ${JSON.stringify(m)}`)
      assert.ok(Math.abs(m.dy) <= 1.5, `${key} の上下中央がずれている: ${JSON.stringify(m)}`)
      assert.ok(Math.abs(m.iconTextDy) <= 1, `${key} のアイコンと文字の上下中心がずれている: ${JSON.stringify(m)}`)
    }
  } finally { await browser.close() }
})
