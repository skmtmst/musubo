import test from 'node:test'
import assert from 'node:assert/strict'
import { connectGuardBrowser } from './browser-session.mjs'
import { openPage } from './browser-env.mjs'
import { stubApi } from './speed-budget.mjs'
import { mockFetch } from './mock-local.mjs'
import { styleDashboardMock } from '../../../../scripts/visual-qa/style-dashboard-mock.mjs'
import { inspectKpiNumberPresence, assessKpiNumberPresence } from './kpi-number-presence.mjs'
import { kpiFitChars, kpiFitUnitPx, kpiRowChars, kpiRowUnitPx } from '../../src/components/shared/kpi-number-text.ts'
import './kpi-number-presence-cases.mjs'

/* 数の帯：増減の札は数字を潰さず横へ置き、収まらない時だけ下へ。補足の段もそろえる。 */
function bandState() {
  const cards = [...document.querySelectorAll('[data-kpi-strip][data-kpi-presentation="band"] > [data-design-version]')]
  return cards.map((card) => {
    const row = card.querySelector('[data-kpi-fit]')
    const value = row?.querySelector('p')
    const chip = card.querySelector('[data-kpi-delta-slot] > *')
    const r = (el) => { const b = el.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, height: b.height } }
    const css = getComputedStyle(row), density = card.closest('[data-kpi-strip]')?.getAttribute('data-kpi-density')
    const size = parseFloat(getComputedStyle(card).getPropertyValue(density === 'compact' ? '--tpl-band-compact-number-size' : '--tpl-band-number-size'))
    const chars = Number(css.getPropertyValue('--kpi-row-chars') || css.getPropertyValue('--kpi-fit-chars'))
    const unit = parseFloat(css.getPropertyValue('--kpi-row-unit') || css.getPropertyValue('--kpi-fit-unit'))
    const naturalWidth = chars * size * 0.62 + unit
    return { card: r(card), value: value ? r(value) : null, chip: chip ? r(chip) : null, rowWidth: row.getBoundingClientRect().width, chipWidth: chip?.getBoundingClientRect().width, gap: parseFloat(css.columnGap), naturalWidth, detail: card.querySelector('[data-kpi-detail]') ? r(card.querySelector('[data-kpi-detail]')) : null }
  })
}

for (const style of ['salon', 'restaurant']) for (const width of [1152, 1280, 1440]) test(`店のダッシュボードの数の帯は数字を消さず札を横か下に置く ${style} ${width}`, async () => {
  styleDashboardMock('PUT', '/api/dashboard/style', new URLSearchParams(), { style })
  const browser = await connectGuardBrowser()
  let page
  try {
    const adapter = { newPage: async options => { const page = await browser.newPage(options); await page.addInitScript(() => { window.__kpiResizeErrors = []; window.addEventListener('error', event => { if (/ResizeObserver loop/.test(event.message)) window.__kpiResizeErrors.push(event.message) }) }); await stubApi(page, mockFetch); return page } }
    page = await openPage(adapter, { baseUrl: process.env.V8_GUARD_BASE || 'http://127.0.0.1:4310', route: style === 'restaurant' ? '/restaurant-test/dashboard' : '/', width, stable: true, requireSuccess: true })
    await page.locator('[data-kpi-strip][data-kpi-presentation="band"]').first().waitFor()
    const check = (cards) => {
      assert.ok(cards.length > 0, '数の帯のカードがある')
      for (const [i, card] of cards.entries()) {
        if (!card.chip) continue
        assert.ok(card.chip.top >= card.value.top - 1 && card.chip.bottom <= card.card.bottom + 1,
          `札は数字の横か下でカード内にある（カード${i}）`)
        const beside = card.chip.top < card.value.bottom
        if (width === 1440) assert.ok(beside, `1440では札は数字の横（カード${i}）`)
        else if (!beside) assert.ok(Math.min(card.rowWidth, card.naturalWidth) + card.chipWidth + card.gap > card.rowWidth - 0.5, `収まる札を下へ落とさない（カード${i}）`)
      }
      for (const key of ['value', 'detail']) {
        const tops = cards.map(card => card[key]?.top).filter(top => top !== undefined)
        assert.ok(Math.max(...tops) - Math.min(...tops) <= 1, `${key}の段がそろう（${tops.join(',')}）`)
      }
      const heights = cards.map((card) => card.card.height)
      assert.ok(Math.max(...heights) - Math.min(...heights) <= 1, `カードの高さがそろう（${heights.join(',')}）`)
    }
    const numbers = (await page.evaluate(inspectKpiNumberPresence)).filter(number => number.presentation === 'band' && number.badges.length)
    assert.ok(numbers.length > 0, '札のある数のマスを点検する')
    for (const number of numbers) assert.deepEqual(assessKpiNumberPresence(number), [], `${number.title}：数字と単位が見える`)
    if (style === 'restaurant') assert.equal(numbers.find(number => number.title === '今日の予約')?.text, '7')
    check(await page.evaluate(bandState))
    if (width === 1440) {
      const previous = await page.evaluate(() => {
        const slot = document.querySelector('[data-kpi-delta-slot]')
        const previous = slot.getAttribute('style')
        slot.style.flex = '1 1 100%'
        return previous
      })
      const broken = await page.evaluate(bandState)
      assert.throws(() => check(broken), /1440では札は数字の横/)
      await page.evaluate(previous => {
        const slot = document.querySelector('[data-kpi-delta-slot]')
        if (previous === null) slot.removeAttribute('style'); else slot.setAttribute('style', previous)
      }, previous)
    }
    if (style === 'salon' && width === 1152) {
      const sample = await page.evaluate(async () => {
        const band = document.querySelector('[data-kpi-strip][data-kpi-presentation="band"]')
        const original = [...band.childNodes], previous = band.getAttribute('style')
        const copy = band.cloneNode(true)
        copy.querySelectorAll('[data-kpi-delta-slot]').forEach(slot => slot.replaceChildren())
        const cards = [...copy.querySelectorAll('[data-design-version]')]
        cards[0].setAttribute('data-kpi-detail-layout', 'qualifier')
        cards[0].querySelector('[data-kpi-detail] > span').textContent = '実課金は未接続（試験：失敗12・正常解約3）'
        band.style.minHeight = '300px'
        band.replaceChildren(...copy.childNodes)
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        const tops = cards.map(card => card.querySelector('[data-kpi-detail]').getBoundingClientRect().top - card.getBoundingClientRect().top)
        band.replaceChildren(...original)
        if (previous === null) band.removeAttribute('style'); else band.setAttribute('style', previous)
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        return tops
      })
      assert.ok(Math.max(...sample) - Math.min(...sample) <= 1 && Math.max(...sample) < 150, '札が無く補足の行数が違う帯は上そろえを保つ')
      await page.evaluate(() => {
        const band = document.querySelector('[data-kpi-strip][data-kpi-presentation="band"]')
        const copy = band.cloneNode(true)
        const cards = [...copy.querySelectorAll('[data-design-version]')]
        cards.forEach(card => card.removeAttribute('data-kpi-detail-layout'))
        cards[0].querySelector('[data-kpi-number]').textContent = '1,234'
        cards[0].querySelector('[data-kpi-fit]').style.setProperty('--kpi-fit-chars', '5')
        cards[0].querySelector('[data-kpi-delta-slot] > *').textContent = '+12%'
        cards[0].querySelector('[data-kpi-detail] > span').textContent = '確かめた予約のうち、はじめての来店と前にも来た方を含みます'
        window.__kpiRowsFixture = { band, children: [...band.childNodes], style: band.getAttribute('style') }
        band.setAttribute('data-kpi-row-fixture', '')
        band.replaceChildren(...copy.childNodes)
      })
      const aligned = () => {
        const band = document.querySelector('[data-kpi-row-fixture]')
        const cards = [...band.querySelectorAll('[data-design-version]')].filter(card => card.getClientRects().length)
        const tops = cards.map(card => card.querySelector('[data-kpi-detail]').getBoundingClientRect().top - card.getBoundingClientRect().top)
        return tops.length >= 5 && Math.max(...tops) - Math.min(...tops) <= 1
      }
      await page.waitForFunction(aligned)
      assert.equal(await page.evaluate(aligned), true, '既定の複数行補足でも大きな数と札の折り返しで段をずらさない')
      await page.evaluate(() => {
        const band = document.querySelector('[data-kpi-row-fixture]')
        const added = band.firstElementChild.cloneNode(true)
        added.setAttribute('data-kpi-added-fixture', '')
        added.hidden = true
        band.style.minHeight = '600px'
        band.append(added)
        added.hidden = false
      })
      await page.waitForFunction(aligned)
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      await page.evaluate(() => {
        document.querySelector('[data-kpi-added-fixture] [data-kpi-delta-slot] > *').style.paddingBlock = '12px'
      })
      await page.waitForFunction(aligned)
      assert.equal(await page.evaluate(aligned), true, '後から増えたマスの高さの変化にも追従する')
      await page.evaluate(() => {
        const { band, children, style } = window.__kpiRowsFixture
        band.replaceChildren(...children)
        band.removeAttribute('data-kpi-row-fixture')
        if (style === null) band.removeAttribute('style'); else band.setAttribute('style', style)
        delete window.__kpiRowsFixture
      })

    }
    /* 文字列が同じでも、実画面で数字だけ0pxなら検出する。 */
    const fault = await page.evaluate(() => {
      const number = [...document.querySelectorAll('[data-kpi-strip] [data-kpi-number]')].find(el => el.getClientRects().length)
      const previous = number.getAttribute('style')
      number.style.setProperty('font-size', '0px', 'important')
      return previous
    })
    const missing = await page.evaluate(inspectKpiNumberPresence)
    assert.ok(missing.some(number => assessKpiNumberPresence(number).includes('zero-font')), '数字を0pxにすると検知する')
    await page.evaluate(previous => {
      const number = [...document.querySelectorAll('[data-kpi-strip] [data-kpi-number]')].find(el => el.getClientRects().length)
      if (previous === null) number.removeAttribute('style')
      else number.setAttribute('style', previous)
    }, fault)
    assert.deepEqual(await page.evaluate(() => window.__kpiResizeErrors), [], '余白の調整でResizeObserver loopを出さない')
  } finally { await page?.close(); await browser.close(); styleDashboardMock('PUT', '/api/dashboard/style', new URLSearchParams(), { style: 'standard' }) }
})

for (const style of ['restaurant', 'salon', 'consult', 'lesson']) for (const width of [1152, 1440]) test(`業種ホームの5列の数の帯は増減の有無で段差を作らず横一列にそろう ${style} ${width}`, async () => {
  styleDashboardMock('PUT', '/api/dashboard/style', new URLSearchParams(), { style })
  const browser = await connectGuardBrowser()
  let page
  try {
    const adapter = { newPage: async options => { const next = await browser.newPage(options); await stubApi(next, mockFetch); return next } }
    page = await openPage(adapter, { baseUrl: process.env.V8_GUARD_BASE || 'http://127.0.0.1:4310', route: '/', width, stable: true, requireSuccess: true })
    await page.locator('[data-kpi-strip][data-kpi-layout="link-row"][data-kpi-presentation="band"]').first().waitFor()
    const cards = await page.evaluate(() => {
      const band = document.querySelector('[data-kpi-strip][data-kpi-layout="link-row"][data-kpi-presentation="band"]')
      return [...band.querySelectorAll(':scope > [data-design-version]')].map(card => {
        const row = card.querySelector('[data-kpi-fit]')
        const value = row?.querySelector('p')
        const number = card.querySelector('[data-kpi-number]')
        const chip = card.querySelector('[data-kpi-delta-slot] > *')
        const detail = card.querySelector('[data-kpi-detail]')
        const r = el => { const b = el.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, height: b.height } }
        const numCss = getComputedStyle(number)
        return {
          card: r(card),
          value: value ? r(value) : null,
          chip: chip ? r(chip) : null,
          detail: detail ? r(detail) : null,
          wrapGap: parseFloat(row.style.getPropertyValue('--kpi-wrap-gap') || '0') || 0,
          fontSize: parseFloat(numCss.fontSize),
          fontWeight: numCss.fontWeight,
          lineHeight: parseFloat(numCss.lineHeight),
        }
      })
    })
    assert.equal(cards.length, 5, '業種ホームの数の帯は5列を維持する')
    assert.ok(cards.some(card => card.chip) && cards.some(card => !card.chip), '増減の札があるマスと無いマスが両方ある')
    const span = values => Math.max(...values) - Math.min(...values)
    assert.ok(span(cards.map(card => card.card.top)) <= 1, '5列が1段に並ぶ')
    assert.ok(span(cards.map(card => card.card.height)) <= 1, '5列の帯の高さがそろう')
    assert.ok(span(cards.map(card => card.value.top)) <= 1, '増減の札の有無で数の上端がずれない')
    assert.ok(span(cards.map(card => card.detail.top)) <= 1, '増減の札の有無で補足の上端がずれない')
    for (const [i, card] of cards.entries()) {
      assert.equal(card.fontSize, 34, `数の文字サイズ34pxを保つ（カード${i}）`)
      assert.equal(card.fontWeight, '500', `数の太さ500を保つ（カード${i}）`)
      assert.equal(card.lineHeight, 36, `数の行高36pxを保つ（カード${i}）`)
      assert.equal(card.wrapGap, 0, `不要な折り返し余白を作らない（カード${i}）`)
      if (card.chip) assert.ok(card.chip.top < card.value.bottom, `増減の札が数字の横に収まる（カード${i}）`)
    }
    const numbers = (await page.evaluate(inspectKpiNumberPresence)).filter(number => number.presentation === 'band')
    assert.equal(numbers.length, 5, '5マスすべての数字を点検する')
    for (const number of numbers) assert.deepEqual(assessKpiNumberPresence(number), [], `${number.title}：数字・単位・札が重ならず見える`)
  } finally { await page?.close(); await browser.close(); styleDashboardMock('PUT', '/api/dashboard/style', new URLSearchParams(), { style: 'standard' }) }
})

test('日付と増減の札が同じ行へ移る境界の幅で数字・単位・札が重ならない（一覧3列・業種ホーム5列）', async () => {
  styleDashboardMock('PUT', '/api/dashboard/style', new URLSearchParams(), { style: 'salon' })
  const browser = await connectGuardBrowser()
  let page
  try {
    const adapter = { newPage: async options => { const next = await browser.newPage(options); await stubApi(next, mockFetch); return next } }
    page = await openPage(adapter, { baseUrl: process.env.V8_GUARD_BASE || 'http://127.0.0.1:4310', route: '/', width: 1152, height: 900, stable: true, requireSuccess: true })
    await page.locator('[data-kpi-strip][data-kpi-layout="link-row"][data-kpi-presentation="band"]').first().waitFor()

    const applyMetrics = async ({ columns, listSkeleton, samples }) => {
      await page.evaluate(({ columns, listSkeleton, samples }) => {
        const band = document.querySelector('[data-kpi-strip][data-kpi-presentation="band"]')
        const parent = band.parentElement
        if (listSkeleton) {
          parent.setAttribute('data-list-skeleton', 'boundary-probe')
          band.removeAttribute('data-kpi-layout')
        } else {
          parent.removeAttribute('data-list-skeleton')
          band.setAttribute('data-kpi-layout', 'link-row')
        }
        const templateChip = band.querySelector('[data-kpi-delta-slot] > *').cloneNode(true)
        const templateUnit = band.querySelector('[data-kpi-unit]').cloneNode(true)
        const cards = [...band.querySelectorAll(':scope > [data-design-version]')]
        while (cards.length < columns) {
          const clone = cards[0].cloneNode(true)
          band.append(clone)
          cards.push(clone)
        }
        cards.forEach((card, index) => {
          card.hidden = index >= columns
          if (index >= columns) return
          const sample = samples[index]
          const fit = card.querySelector('[data-kpi-fit]')
          const num = card.querySelector('[data-kpi-number]')
          let unit = card.querySelector('[data-kpi-unit]')
          if (sample.unit) {
            if (!unit) {
              unit = templateUnit.cloneNode(true)
              num.parentElement.after(unit)
            }
            unit.textContent = sample.unit
          } else if (unit) {
            unit.remove()
          }
          num.textContent = sample.text
          fit.style.setProperty('--kpi-fit-chars', String(sample.fitChars))
          fit.style.setProperty('--kpi-fit-unit', `${sample.fitUnit}px`)
          fit.style.setProperty('--kpi-row-chars', String(sample.rowChars))
          fit.style.setProperty('--kpi-row-unit', `${sample.rowUnit}px`)
          let slot = card.querySelector('[data-kpi-delta-slot]')
          if (sample.delta) {
            if (!slot) {
              slot = document.createElement('span')
              slot.setAttribute('data-kpi-delta-slot', '')
              slot.className = templateChip.parentElement?.className || ''
              fit.append(slot)
            }
            const chip = templateChip.cloneNode(true)
            const spans = [...chip.querySelectorAll('span')]
            if (spans[0]) spans[0].textContent = sample.delta
            slot.replaceChildren(chip)
          } else if (slot) {
            slot.replaceChildren()
          }
        })
      }, { columns, listSkeleton, samples })
    }

    const measureAt = async (width) => {
      await page.setViewportSize({ width, height: 900 })
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      const presence = (await page.evaluate(inspectKpiNumberPresence)).filter(item => item.presentation === 'band')
      const states = await page.evaluate(() => {
        const band = document.querySelector('[data-kpi-strip][data-kpi-presentation="band"]')
        const cards = [...band.querySelectorAll(':scope > [data-design-version]')].filter(card => !card.hidden)
        return cards.map(card => {
          const value = card.querySelector('[data-kpi-fit] > p')
          const num = card.querySelector('[data-kpi-number]')
          const unit = card.querySelector('[data-kpi-unit]')
          const chip = card.querySelector('[data-kpi-delta-slot] > *')
          if (!chip || !value || !num) return { hasChip: false }
          const vr = value.getBoundingClientRect()
          const nr = num.getBoundingClientRect()
          const ur = unit ? unit.getBoundingClientRect() : null
          const cr = chip.getBoundingClientRect()
          const beside = cr.top < vr.bottom - 1
          const contentRight = ur ? Math.max(nr.right, ur.right) : nr.right
          return {
            hasChip: true,
            beside,
            overlapPx: beside ? Math.round((contentRight - cr.left) * 100) / 100 : 0,
            verticalOverlapPx: !beside ? Math.round((vr.bottom - cr.top) * 100) / 100 : 0,
          }
        })
      })
      return { presence, states }
    }

    const verifyBoundary = async (label, config, minW, maxW, extraWidths) => {
      await applyMetrics(config)
      const low = await measureAt(minW)
      const high = await measureAt(maxW)
      assert.equal(low.states[0].beside, false, `${label}：狭い幅(${minW}px)では札が下の行へ折り返す`)
      assert.equal(high.states[0].beside, true, `${label}：広い幅(${maxW}px)では札が同じ行へ収まる`)
      let lo = minW, hi = maxW
      while (hi - lo > 1) {
        const mid = Math.floor((lo + hi) / 2)
        const m = await measureAt(mid)
        if (m.states[0].beside) hi = mid
        else lo = mid
      }
      const widths = [...new Set([...extraWidths, hi - 3, hi - 2, hi - 1, hi, hi + 1, hi + 2, hi + 3])]
        .filter(w => w >= 900 && w <= 2200)
        .sort((a, b) => a - b)
      let sawBelow = false, sawBeside = false
      for (const w of widths) {
        const { presence, states } = await measureAt(w)
        if (states[0].beside) sawBeside = true; else sawBelow = true
        for (const item of presence) {
          assert.deepEqual(assessKpiNumberPresence(item), [], `${label} ${w}px (${item.title})：数字・単位・札が重ならず欠けない`)
        }
        for (const [i, st] of states.entries()) {
          if (!st.hasChip) continue
          assert.ok(st.overlapPx <= 0.5, `${label} ${w}px カード${i}：横並びで重ならない（overlap=${st.overlapPx}px）`)
          assert.ok(st.verticalOverlapPx <= 1, `${label} ${w}px カード${i}：折り返しで重ならない（vOverlap=${st.verticalOverlapPx}px）`)
        }
      }
      assert.ok(sawBelow && sawBeside, `${label}：札の折り返し境界（${hi}px）の前後を両方検査した`)
    }

    const sample = (text, unit, delta) => ({
      text,
      unit,
      delta,
      fitChars: kpiFitChars(text),
      fitUnit: unit ? kpiFitUnitPx(unit) : 0,
      rowChars: kpiRowChars(text),
      rowUnit: unit ? kpiRowUnitPx(unit) : 0,
    })

    await verifyBoundary(
      '一覧3列の日付と札',
      {
        columns: 3,
        listSkeleton: true,
        samples: [
          sample('2026/12/13', '', '+12'),
          sample('2026/12/13', '', null),
          sample('01/13 11:00', '', '+5'),
        ],
      },
      1152,
      1360,
      [1152, 1170, 1171, 1172, 1185, 1200],
    )

    await verifyBoundary(
      '業種ホーム5列の日付・複合単位と札',
      {
        columns: 5,
        listSkeleton: false,
        samples: [
          sample('12/13/26', '', '+12'),
          sample('2026/12/13', '', '+12'),
          sample('7', '組・23人', '+2組'),
          sample('12.4', '%', '+0.3pt'),
          sample('1.9', '%', '+0.3pt'),
        ],
      },
      1152,
      1680,
      [1152, 1171, 1280, 1440, 1920],
    )
  } finally { await page?.close(); await browser.close(); styleDashboardMock('PUT', '/api/dashboard/style', new URLSearchParams(), { style: 'standard' }) }
})

test('札のない数や日時の文字縮小には従来の見積もりを使い、シナリオ詳細1440の34pxとEC1152の大きさを保つ', async () => {
  const browser = await connectGuardBrowser()
  let page
  try {
    const adapter = { newPage: async options => { const next = await browser.newPage(options); await stubApi(next, mockFetch); return next } }
    const baseUrl = process.env.V8_GUARD_BASE || 'http://127.0.0.1:4310'

    styleDashboardMock('PUT', '/api/dashboard/style', new URLSearchParams(), { style: 'standard' })
    page = await openPage(adapter, { baseUrl, route: '/scenarios/detail?id=scenario-0-paused', width: 1440, stable: true, requireSuccess: true })
    await page.locator('[data-kpi-strip][data-kpi-presentation="band"]').first().waitFor()
    const scenarioCards = await page.evaluate(() => {
      const band = document.querySelector('[data-kpi-strip][data-kpi-presentation="band"]')
      return [...band.querySelectorAll(':scope > [data-design-version]')].map(card => {
        const title = card.querySelector('[data-kpi-label]')?.textContent?.trim() ?? ''
        const num = card.querySelector('[data-kpi-number]')
        const unit = card.querySelector('[data-kpi-unit]')?.textContent?.trim() ?? ''
        const cs = getComputedStyle(num)
        return { title, text: num.textContent, unit, fontSize: parseFloat(cs.fontSize), fontWeight: cs.fontWeight, lineHeight: parseFloat(cs.lineHeight) }
      })
    })
    const dropCard = scenarioCards.find(card => card.title.includes('離脱が多い所'))
    assert.ok(dropCard, 'シナリオ詳細に「離脱が多い所」のマスがある')
    assert.equal(dropCard.text, '3→4')
    assert.equal(dropCard.unit, '通目')
    for (const card of scenarioCards) {
      assert.equal(card.fontSize, 34, `シナリオ詳細1440の「${card.title}」(${card.text}${card.unit})は34pxを保つ`)
      assert.equal(card.fontWeight, '500', `シナリオ詳細1440の「${card.title}」は太さ500を保つ`)
      assert.equal(card.lineHeight, 36, `シナリオ詳細1440の「${card.title}」は行高36pxを保つ`)
    }
    await page.close()
    page = null

    styleDashboardMock('PUT', '/api/dashboard/style', new URLSearchParams(), { style: 'ec' })
    page = await openPage(adapter, { baseUrl, route: '/', width: 1152, stable: true, requireSuccess: true })
    await page.locator('[data-kpi-strip][data-kpi-appearance="cards"]').first().waitFor()
    const ecNext = await page.evaluate(() => {
      const strip = document.querySelector('[data-kpi-strip][data-kpi-appearance="cards"]')
      const card = [...strip.querySelectorAll(':scope > [data-design-version]')].find(el => (el.querySelector('[data-kpi-label]')?.textContent ?? '').includes('次の配信'))
      if (!card) return null
      const fit = card.querySelector('[data-kpi-fit]')
      const num = card.querySelector('[data-kpi-number]')
      const cardCs = getComputedStyle(card)
      const contentWidth = card.getBoundingClientRect().width - parseFloat(cardCs.paddingInlineStart) - parseFloat(cardCs.paddingInlineEnd)
      return {
        text: num.textContent,
        fontSize: parseFloat(getComputedStyle(num).fontSize),
        fitChars: Number(fit.style.getPropertyValue('--kpi-fit-chars')),
        rowChars: Number(fit.style.getPropertyValue('--kpi-row-chars')),
        contentWidth,
      }
    })
    assert.ok(ecNext, 'ECホームに「次の配信」のカードがある')
    assert.equal(ecNext.text, '01/13 11:00')
    assert.equal(ecNext.fitChars, 9.35, 'ECの次の配信の文字縮小は従来の字数見積もり(9.35)を使う')
    assert.equal(ecNext.rowChars, 9.99, '安全側の折り返し見積もり(9.99)は別変数に持つ')
    const expectedFont = Math.min(34, ecNext.contentWidth / (9.35 * 0.62))
    assert.ok(Math.abs(ecNext.fontSize - expectedFont) <= 0.05 && ecNext.fontSize > 27.5, `EC1152の次の配信は直す前の文字サイズを保つ（actual=${ecNext.fontSize}, expected=${expectedFont}）`)
    await page.close()
    page = null

    styleDashboardMock('PUT', '/api/dashboard/style', new URLSearchParams(), { style: 'standard' })
    page = await openPage(adapter, { baseUrl, route: '/', width: 1152, stable: true, requireSuccess: true })
    await page.locator('[data-kpi-strip][data-kpi-appearance="cards"]').first().waitFor()
    await page.evaluate((entries) => {
      const strip = document.querySelector('[data-kpi-strip][data-kpi-appearance="cards"]')
      const cards = [...strip.querySelectorAll(':scope > [data-design-version]')]
      const templateChip = strip.querySelector('[data-kpi-delta-slot] > *').cloneNode(true)
      const templateSlotClass = strip.querySelector('[data-kpi-delta-slot]')?.className || ''
      entries.forEach((entry, index) => {
        const card = cards[index]
        if (!card || !entry) return
        card.querySelector('[data-kpi-badge]')?.remove()
        const fit = card.querySelector('[data-kpi-fit]')
        const num = card.querySelector('[data-kpi-number]')
        const unit = card.querySelector('[data-kpi-unit]')
        if (unit) unit.remove()
        num.textContent = entry.text
        fit.style.setProperty('--kpi-fit-chars', String(entry.fitChars))
        fit.style.setProperty('--kpi-fit-unit', '0px')
        fit.style.setProperty('--kpi-row-chars', String(entry.rowChars))
        fit.style.setProperty('--kpi-row-unit', '0px')
        let slot = card.querySelector('[data-kpi-delta-slot]')
        if (!slot) {
          slot = document.createElement('span')
          slot.setAttribute('data-kpi-delta-slot', '')
          slot.className = templateSlotClass
          fit.append(slot)
        }
        const chip = templateChip.cloneNode(true)
        const spans = [...chip.querySelectorAll('span')]
        if (spans[0]) spans[0].textContent = entry.delta
        for (const extra of spans.slice(1)) extra.remove()
        slot.replaceChildren(chip)
      })
    }, [
      { text: '3→4通目', delta: '+12', fitChars: kpiFitChars('3→4通目'), rowChars: kpiRowChars('3→4通目') },
      { text: '2026/12/13', delta: '+12', fitChars: kpiFitChars('2026/12/13'), rowChars: kpiRowChars('2026/12/13') },
    ])

    for (const width of [1152, 1171]) {
      await page.setViewportSize({ width, height: 900 })
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      const presence = (await page.evaluate(inspectKpiNumberPresence)).filter(item => item.presentation === 'band')
      for (const item of presence) {
        assert.deepEqual(assessKpiNumberPresence(item), [], `cards型4列 ${width}px (${item.title})：数字と札が重ならない`)
      }
      const states = await page.evaluate(() => {
        const strip = document.querySelector('[data-kpi-strip][data-kpi-appearance="cards"]')
        return [...strip.querySelectorAll(':scope > [data-design-version]')].map((card, index) => {
          const fit = card.querySelector('[data-kpi-fit]')
          const num = card.querySelector('[data-kpi-number]')
          const value = card.querySelector('[data-kpi-fit] > p')
          const chip = card.querySelector('[data-kpi-delta-slot] > *')
          const cardCs = getComputedStyle(card)
          const contentWidth = card.getBoundingClientRect().width - parseFloat(cardCs.paddingInlineStart) - parseFloat(cardCs.paddingInlineEnd)
          const nr = num.getBoundingClientRect()
          const vr = value.getBoundingClientRect()
          const cr = chip ? chip.getBoundingClientRect() : null
          const overlapX = cr ? Math.max(0, Math.min(nr.right, cr.right) - Math.max(nr.left, cr.left)) : 0
          const overlapY = cr ? Math.max(0, Math.min(nr.bottom, cr.bottom) - Math.max(nr.top, cr.top)) : 0
          return {
            index,
            text: num.textContent,
            fontSize: parseFloat(getComputedStyle(num).fontSize),
            fitChars: Number(fit.style.getPropertyValue('--kpi-fit-chars')),
            contentWidth,
            hasChip: Boolean(cr),
            beside: cr ? cr.top < vr.bottom - 1 : false,
            overlapArea: Math.round(overlapX * overlapY * 100) / 100,
          }
        })
      })
      assert.equal(states[0].fontSize, 34, `cards型4列 ${width}px (3→4通目)は34pxを保つ`)
      for (const target of states.slice(0, 2)) {
        const expectedTargetFont = Math.min(34, target.contentWidth / (target.fitChars * 0.62))
        assert.equal(target.overlapArea, 0, `cards型4列 ${width}px (${target.text})は札と重ならない`)
        assert.equal(target.beside, false, `cards型4列 ${width}px (${target.text})は安全幅が足りない札を次の段へ送る`)
        assert.ok(Math.abs(target.fontSize - expectedTargetFont) <= 0.05, `cards型4列 ${width}px (${target.text})は従来の縮小計算の文字サイズを保つ`)
      }
      const shortCard = states[3]
      assert.equal(shortCard.fontSize, 34, `cards型4列 ${width}px の短い数は34pxを保つ`)
      assert.equal(shortCard.beside, true, `cards型4列 ${width}px の収まる札は数字の横に残る`)
      assert.equal(shortCard.overlapArea, 0, `cards型4列 ${width}px の短い数も札と重ならない`)
    }

    await page.setViewportSize({ width: 1152, height: 900 })
    const faultOverlap = await page.evaluate(() => {
      const strip = document.querySelector('[data-kpi-strip][data-kpi-appearance="cards"]')
      const card = strip.querySelector(':scope > [data-design-version]')
      const fit = card.querySelector('[data-kpi-fit]')
      const val = fit.querySelector('p')
      const slot = card.querySelector('[data-kpi-delta-slot]')
      const num = card.querySelector('[data-kpi-number]')
      const chip = slot.querySelector(':scope > *')
      fit.style.display = 'contents'
      val.style.gridColumn = '1'
      val.style.gridRow = '2'
      slot.style.gridColumn = '2'
      slot.style.gridRow = '2'
      const nr = num.getBoundingClientRect()
      const cr = chip.getBoundingClientRect()
      const overlapX = Math.max(0, Math.min(nr.right, cr.right) - Math.max(nr.left, cr.left))
      const overlapY = Math.max(0, Math.min(nr.bottom, cr.bottom) - Math.max(nr.top, cr.top))
      fit.style.removeProperty('display')
      val.style.removeProperty('grid-column')
      val.style.removeProperty('grid-row')
      slot.style.removeProperty('grid-column')
      slot.style.removeProperty('grid-row')
      return overlapX * overlapY
    })
    assert.ok(faultOverlap > 100, 'cards型の折り返しを外してgrid固定に戻すと3→4通目と札の重なりを検出する')
  } finally { await page?.close(); await browser.close(); styleDashboardMock('PUT', '/api/dashboard/style', new URLSearchParams(), { style: 'standard' }) }
})
