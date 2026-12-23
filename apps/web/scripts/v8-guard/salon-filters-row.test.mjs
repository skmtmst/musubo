import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { connectGuardBrowser } from './browser-session.mjs'
import { PARITY_INIT } from '../../../../scripts/visual-qa/v8-parity.mjs'
import { styleDashboardMock } from '../../../../scripts/visual-qa/style-dashboard-mock.mjs'
import { stubApi } from './speed-budget.mjs'
import { mockFetch } from './mock-local.mjs'

/*
 * サロンの盤の日付の段（B27/B28 を本物の静的出力で見る）。
 *
 * 1152 では白い板が 1100 未満になり折り返しが有効化されるが、日付の段は
 * 1段に保つ（読み直すを2段目へ落とさない）。担当の欄は4字名が入る幅。
 * 同じ行・表示/非表示・欄幅・はみ出しだけを見て、同梱書体の読み込み完了を
 * 待ってから測る（CI の書体での配置検査。文言の切れ自体は見ない）。
 * 文言の切れ（数の帯の補足）は unit 試験と前後写真で守る。
 * SALON_GUARD_DELAY_MS に応答遅延msを渡すと API を遅らせて測る（遅延耐性の検査用）。
 */
const root = resolve(fileURLToPath(new URL('../../out/', import.meta.url)))
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' }

/* 盤の業種だけサロンへ寄せ、他は本物の応答器に任せる。 */
async function salonFetch(method, path) {
  const delay = Number(process.env.SALON_GUARD_DELAY_MS ?? 0)
  if (delay > 0 && path.includes('/api/dashboard/')) await new Promise(done => setTimeout(done, delay))
  const answered = await mockFetch(method, path)
  if (method === 'GET' && path.startsWith('/api/dashboard/style') && answered.status === 200) {
    try {
      const body = JSON.parse(answered.body)
      if (body?.data) {
        body.data.style = 'salon'
        body.data.styleSelected = true
        return { ...answered, body: JSON.stringify(body) }
      }
    } catch { /* 壊れた応答はそのまま運ぶ */ }
  }
  return answered
}

function measure() {
  const reload = [...document.querySelectorAll('button')].find((el) => el.textContent.trim() === '読み直す')
  const staff = document.querySelector('[aria-label="担当"]')
  const updated = [...document.querySelectorAll('span')].find((el) => /^更新 \d/.test(el.textContent.trim()))
  const staffField = (() => {
    let node = staff?.closest('[data-entity-picker-field]')?.parentElement?.closest('[data-entity-picker-field]')
    return node ?? null
  })()
  const box = (el) => {
    if (!el) return null
    const rect = el.getBoundingClientRect()
    return { y: rect.y, width: rect.width, hidden: rect.width === 0 && rect.height === 0 }
  }
  return {
    reload: box(reload),
    staff: box(staff),
    staffFieldWidth: staffField ? staffField.getBoundingClientRect().width : null,
    updatedHidden: !updated || updated.getBoundingClientRect().width === 0,
    pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  }
}

let server, base
before(async () => {
  assert.ok(existsSync(join(root, 'version.json')), '本物の静的出力を先に組み立てる')
  server = createServer((req, res) => {
    const path = resolve(root, `.${new URL(req.url, 'http://localhost').pathname}`)
    const file = [path, `${path}.html`, join(path, 'index.html')].find(file => file.startsWith(`${root}/`) && existsSync(file) && statSync(file).isFile())
    if (!file) { res.writeHead(404); res.end(); return }
    res.writeHead(200, { 'content-type': mime[extname(file)] ?? 'application/octet-stream' })
    res.end(readFileSync(file))
  })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  base = `http://127.0.0.1:${server.address().port}`
})
after(() => new Promise(done => server.close(done)))

async function open(browser, width) {
  const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: 'reduce' })
  await stubApi(page, salonFetch)
  await page.addInitScript((init) => {
    for (const [key, value] of Object.entries(init)) localStorage.setItem(key, value)
  }, PARITY_INIT)
  const response = await page.goto(`${base}/`)
  assert.ok(response?.ok())
  await page.getByRole('button', { name: '読み直す', exact: true }).waitFor()
  /* 読み直すは取得前にも出る。更新時刻は summary/schedule 完了後に描かれるので、DOM出現を待つ（1152 では非表示のため attached 待ち）。 */
  await page.waitForFunction(() => [...document.querySelectorAll('span')].some((el) => /^更新 \d/.test(el.textContent.trim())))
  await page.evaluate(() => document.fonts.ready)
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
  return page
}

test('1152 で日付の段は1段・担当欄は143px以上・横はみ出しなし（B27/B28）', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await open(browser, 1152)
    try {
      const row = await page.evaluate(measure)
      assert.ok(row.reload && row.staff, `日付の段が描かれない ${JSON.stringify(row)}`)
      assert.ok(Math.abs(row.reload.y - row.staff.y) <= 2, `読み直すが段落ちした ${JSON.stringify(row)}`)
      assert.ok(row.updatedHidden, `狭い板で更新時刻を隠さない ${JSON.stringify(row)}`)
      assert.ok(row.staffFieldWidth !== null && row.staffFieldWidth >= 143, `担当欄が狭い ${JSON.stringify(row)}`)
      assert.ok(row.pageOverflow <= 0, `横にはみ出す ${JSON.stringify(row)}`)
      // 故障の検出：更新時刻を戻すと読み直すが落ち、担当欄を戻すと幅が足りない。
      await page.evaluate(() => {
        const updated = [...document.querySelectorAll('span')].find((el) => /^更新 \d/.test(el.textContent.trim()))
        if (updated) updated.style.setProperty('display', 'inline', 'important')
      })
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
      const broken = await page.evaluate(measure)
      assert.ok(Math.abs(broken.reload.y - broken.staff.y) > 2, '更新時刻を戻した故障を検出する')
      await page.evaluate(() => {
        const updated = [...document.querySelectorAll('span')].find((el) => /^更新 \d/.test(el.textContent.trim()))
        if (updated) updated.style.removeProperty('display')
      })
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
      const fixed = await page.evaluate(measure)
      assert.ok(Math.abs(fixed.reload.y - fixed.staff.y) <= 2, '更新時刻を隠すと段が戻る')
    } finally { await page.close() }
  } finally { await browser.close() }
})

test('1440 では更新時刻を出したまま日付の段は1段', async () => {
  const browser = await connectGuardBrowser()
  try {
    const page = await open(browser, 1440)
    try {
      const row = await page.evaluate(measure)
      assert.ok(row.reload && row.staff, `日付の段が描かれない ${JSON.stringify(row)}`)
      assert.ok(Math.abs(row.reload.y - row.staff.y) <= 2, `読み直すが段落ちした ${JSON.stringify(row)}`)
      assert.ok(!row.updatedHidden, `広い板で更新時刻が消えた ${JSON.stringify(row)}`)
      assert.ok(row.pageOverflow <= 0, `横にはみ出す ${JSON.stringify(row)}`)
    } finally { await page.close() }
  } finally { await browser.close() }
})

const ALL_STYLES = ['standard', 'restaurant', 'salon', 'consult', 'lesson', 'ec']
const INDUSTRY_STYLES = new Set(['restaurant', 'salon', 'consult', 'lesson'])
const COMPARE_LABELS = ['先週の同じ曜日', '前の期間', '前年の同じ時期']

function styleFetchFor(style) {
  return async (method, path) => {
    const answered = await mockFetch(method, path)
    if (method === 'GET' && path.startsWith('/api/dashboard/style') && answered.status === 200) {
      try {
        const body = JSON.parse(answered.body)
        if (body?.data) {
          body.data.style = style
          body.data.styleSelected = true
          body.data.styleMode = 'configured'
          return { ...answered, body: JSON.stringify(body) }
        }
      } catch { /* 壊れた応答はそのまま運ぶ */ }
    }
    return answered
  }
}

function measureTopFilterRow() {
  const round = (n) => Math.round(n * 10) / 10
  const rectOf = (el) => {
    const b = el.getBoundingClientRect()
    return {
      left: round(b.left),
      top: round(b.top),
      right: round(b.right),
      bottom: round(b.bottom),
      width: round(b.width),
      height: round(b.height),
      centerY: round(b.top + b.height / 2),
    }
  }
  const pageOverflow = document.documentElement.scrollWidth - document.documentElement.clientWidth
  const compareTrigger = document.querySelector('[aria-label="比べる"]')
  const periodGroup = document.querySelector('[aria-label="期間"]') ?? document.querySelector('[aria-label="集計期間"]')
  const rowEl =
    compareTrigger?.closest('[data-toolbar-layout="slots"]') ??
    compareTrigger?.parentElement?.parentElement ??
    periodGroup?.closest('[data-toolbar-layout="slots"]') ??
    periodGroup?.parentElement ??
    null

  let compare = null
  if (compareTrigger) {
    const frame = compareTrigger.closest('[data-choice-field]') ?? compareTrigger.closest('[data-entity-picker-field]') ?? compareTrigger
    const valueEl = frame.querySelector('[data-select-value], [data-choice-value]')
    const chevronEl = frame.querySelector('[data-choice-chevron], svg')
    let rangeRight = 0
    let rangeWidth = 0
    if (valueEl) {
      const range = document.createRange()
      range.selectNodeContents(valueEl)
      const rb = range.getBoundingClientRect()
      rangeRight = round(rb.right)
      rangeWidth = round(rb.width)
    }
    const chevronLeft = chevronEl ? round(chevronEl.getBoundingClientRect().left) : Infinity
    const sw = valueEl ? valueEl.scrollWidth : 0
    const cw = valueEl ? valueEl.clientWidth : 0
    const clipped = !valueEl || sw > cw + 0.5 || rangeWidth > cw + 0.5 || rangeRight > chevronLeft + 0.5
    compare = {
      text: valueEl?.textContent?.trim() ?? '',
      title: valueEl?.getAttribute('title') ?? null,
      width: round(frame.getBoundingClientRect().width),
      scrollWidth: sw,
      clientWidth: cw,
      rangeWidth,
      rangeRight,
      chevronLeft: Number.isFinite(chevronLeft) ? chevronLeft : null,
      clipped,
      inSingleRowToolbar: Boolean(compareTrigger.closest('[data-list-toolbar][data-toolbar-single-row]')),
    }
  }

  let rowLines = 0
  let rowRightOverflow = 0
  const overlaps = []
  if (rowEl) {
    const flatten = (el) => {
      const cs = getComputedStyle(el)
      if (cs.display === 'none' || cs.visibility === 'hidden') return []
      if (cs.display === 'contents' || el.hasAttribute('data-toolbar-end')) return [...el.children].flatMap(flatten)
      return [el]
    }
    const items = [...rowEl.children]
      .flatMap(flatten)
      .filter((el) => {
        const b = el.getBoundingClientRect()
        return b.width > 0.5 && b.height > 0.5
      })
      .map((el) => ({ text: (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 30), ...rectOf(el) }))
    const centers = []
    for (const item of items) {
      if (!centers.some((cy) => Math.abs(cy - item.centerY) <= 10)) centers.push(item.centerY)
    }
    rowLines = centers.length
    const rowBox = rowEl.getBoundingClientRect()
    for (const item of items) {
      rowRightOverflow = Math.max(rowRightOverflow, round(item.right - rowBox.right))
    }
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i]
        const b = items[j]
        const dx = Math.min(a.right, b.right) - Math.max(a.left, b.left)
        const dy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
        if (dx > 0.5 && dy > 0.5) overlaps.push({ a: a.text, b: b.text, dx: round(dx), dy: round(dy) })
      }
    }
  }

  return { pageOverflow, rowLines, rowRightOverflow, overlaps, compare }
}

async function openDashboardStyle(browser, style, width, routePath = '/') {
  styleDashboardMock('PUT', '/api/dashboard/style', new URLSearchParams(), { style })
  const context = await browser.newContext({ viewport: { width, height: 900 }, locale: 'ja-JP', timezoneId: 'Asia/Tokyo', reducedMotion: 'reduce' })
  const page = await context.newPage()
  await stubApi(page, styleFetchFor(style))
  await page.addInitScript((init) => {
    for (const [key, value] of Object.entries(init)) localStorage.setItem(key, value)
    localStorage.setItem('lh:v8:first-run-popup-dismissed:visual-qa-account', '1')
  }, PARITY_INIT)
  const response = await page.goto(`${base}${routePath}`)
  assert.ok(response?.ok())
  if (INDUSTRY_STYLES.has(style)) {
    await page.locator('[aria-label="比べる"]').first().waitFor({ state: 'visible', timeout: 30000 })
  } else {
    await page.locator('[aria-label="集計期間"]').first().waitFor({ state: 'visible', timeout: 30000 })
  }
  await page.waitForFunction(() => !document.querySelector('[data-pending="true"]'), null, { timeout: 30000 })
  await page.evaluate(() => document.fonts.ready)
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
  return { context, page }
}

for (const style of ALL_STYLES) {
  for (const width of [1024, 1152, 1440]) {
    test(`6スタイルのホーム上の段（${style}・${width}px）は1行・はみ出し0・重なり0で比べる条件を省略せず読める`, async () => {
      const browser = await connectGuardBrowser()
      try {
        const routes = INDUSTRY_STYLES.has(style) ? ['/', '/?tab=analytics'] : ['/']
        for (const routePath of routes) {
          const { context, page } = await openDashboardStyle(browser, style, width, routePath)
          try {
            const state = await page.evaluate(measureTopFilterRow)
            assert.equal(state.rowLines, 1, `${style} ${routePath} @${width}: 道具の段が1行でない ${JSON.stringify(state)}`)
            assert.ok(state.pageOverflow <= 0, `${style} ${routePath} @${width}: 画面横はみ出し ${JSON.stringify(state)}`)
            assert.ok(state.rowRightOverflow <= 1, `${style} ${routePath} @${width}: 段の右端はみ出し ${JSON.stringify(state)}`)
            assert.deepEqual(state.overlaps, [], `${style} ${routePath} @${width}: 操作の重なり ${JSON.stringify(state)}`)

            if (INDUSTRY_STYLES.has(style)) {
              assert.ok(state.compare, `${style} ${routePath} @${width}: 比べる欄がない`)
              assert.equal(state.compare.inSingleRowToolbar, true, `${style} ${routePath} @${width}: 共通の1行道具の段を使っていない`)
              assert.equal(state.compare.clipped, false, `${style} ${routePath} @${width}: 比べる欄が省略されている ${JSON.stringify(state.compare)}`)
              assert.equal(state.compare.text, '比べる：先週の同じ曜日')

              // 3つの比較条件すべてで省略されず1行・重なり0・はみ出し0を保ち、狭い幅に潰した故障を赤で検出する。
              if (style === 'restaurant' && routePath === '/') {
                for (const label of COMPARE_LABELS.slice(1).concat(COMPARE_LABELS[0])) {
                  await page.locator('[aria-label="比べる"]').first().click()
                  await page.getByRole('option', { name: label }).click()
                  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
                  const switched = await page.evaluate(measureTopFilterRow)
                  assert.equal(switched.compare?.text, `比べる：${label}`)
                  assert.equal(switched.compare?.clipped, false, `条件「${label}」が省略された ${JSON.stringify(switched.compare)}`)
                  assert.equal(switched.rowLines, 1, `条件「${label}」で段落ちした ${JSON.stringify(switched)}`)
                  assert.ok(switched.pageOverflow <= 0)
                  assert.deepEqual(switched.overlaps, [])
                }

                await page.evaluate(() => {
                  const trigger = document.querySelector('[aria-label="比べる"]')
                  const root = trigger?.parentElement
                  if (root) {
                    root.style.setProperty('width', '176px', 'important')
                    root.style.setProperty('min-width', '176px', 'important')
                  }
                  if (trigger) {
                    trigger.style.setProperty('width', '176px', 'important')
                    trigger.style.setProperty('min-width', '176px', 'important')
                  }
                })
                await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
                const narrowed = await page.evaluate(measureTopFilterRow)
                assert.equal(narrowed.compare?.clipped, true, '176pxへ狭めた故障を省略として検出する')
              }
            }
          } finally {
            await context.close()
          }
        }
      } finally {
        await browser.close()
      }
    })
  }
}
