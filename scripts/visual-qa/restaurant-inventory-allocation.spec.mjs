import { test, expect } from '@playwright/test'
import { base, openFixture } from './first-steps-guide-fixture.mjs'

test('埋まっている卓が多くても空き席数を隠さず、全文を確認できる', async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await openFixture(page, { width: 1440, height: 1000, initialGuide: { phase: 'done' } })
  const standard = { otaCapacity: 8, lineCapacity: 6, walkInCapacity: 6 }
  await page.route('**/api/restaurant-test/inventory/day?**', route => route.fulfill({ json: {
    success: true,
    allocation: { version: 4, standard, day: null, hoursStatus: 'open' },
    closures: [],
    data: [{
      id: 'crowded-slot', starts_at: '2026-11-25T10:00:00.000Z', slot_minutes: 30,
      total_capacity: 26, reserved_count: 22, freeSeats: 4, occupied_seats: 22,
      occupiedTableIds: ['tbl-8', 'tbl-1', 'tbl-2', 'tbl-3', 'tbl-4', 'tbl-6', 'tbl-7'],
      ota_capacity: 8, line_capacity: 6, walk_in_capacity: 6, allocationSource: 'standard',
    }],
  } }))
  await page.goto(`${base}/restaurant-test/inventory`)
  const row = page.getByRole('row').filter({ has: page.getByRole('button', { name: '19:00', exact: true }) })
  const codes = '個室A・T1〜T4・C1・C2'
  const occupied = row.getByText(codes, { exact: true })
  const free = row.getByRole('cell', { name: '4席', exact: true })
  await expect(occupied).toHaveAttribute('title', codes)
  for (const width of [1440, 1152]) {
    await page.setViewportSize({ width, height: 1000 })
    await expect(free).toBeVisible()
    const clipping = await occupied.evaluate(element => {
      const { overflowX, textOverflow } = getComputedStyle(element)
      return { overflowX, textOverflow, clipped: element.scrollWidth > element.clientWidth }
    })
    expect(clipping).toEqual({ overflowX: 'hidden', textOverflow: 'ellipsis', clipped: true })
    const [list, count] = await Promise.all([occupied.boundingBox(), free.boundingBox()])
    expect(list.x + list.width).toBeLessThanOrEqual(count.x)
    await page.screenshot({ path: info.outputPath(`stock-crowded-${width}.png`) })
  }
  await expect(occupied).toHaveAttribute('tabindex', '0')
  await occupied.focus()
  await expect(page.getByRole('tooltip')).toHaveText(codes)
})

for (const [width, height] of [[1440, 900], [390, 844]]) {
  test(`共通配分・日別・時間別を同じ画面から変更できる（${width}px）`, async ({ page }, info) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await openFixture(page, { width, height, initialGuide: { phase: 'done' } })
    const standard = { otaCapacity: 8, lineCapacity: 6, walkInCapacity: 6 }
    const writes = []
    let version = 4
    let day = null
    let slot = { otaCapacity: 5, lineCapacity: 7, walkInCapacity: 1 }
    await page.route('**/api/restaurant-test/inventory/day?**', route => route.fulfill({ json: {
      success: true,
      allocation: { version, standard, day, hoursStatus: 'open' },
      closures: [],
      data: [{
        id: 'test-slot', starts_at: '2026-11-25T10:00:00.000Z', slot_minutes: 30, reserved_count: 4,
        total_capacity: 26, freeSeats: 20, occupied_seats: 6, occupiedTableIds: ['tbl-1'],
        ota_capacity: (slot ?? day ?? standard).otaCapacity,
        line_capacity: (slot ?? day ?? standard).lineCapacity,
        walk_in_capacity: (slot ?? day ?? standard).walkInCapacity,
        allocationSource: slot ? 'slot' : day ? 'day' : 'standard',
      }],
    } }))
    await page.route('**/api/restaurant-test/inventory/allocation?**', route => {
      const body = route.request().postDataJSON()
      writes.push(body)
      if (body.scope === 'standard') Object.assign(standard, body.allocation)
      if (body.scope === 'day') day = body.allocation
      if (body.scope === 'slot') slot = body.allocation
      version += 1
      return route.fulfill({ json: { success: true, data: { version } } })
    })
    const modal = page.getByRole('dialog')
    const open = name => page.getByRole('button', { name, exact: true }).click()
    const change = (name, value) => modal.getByRole('spinbutton', { name, exact: true }).fill(value)
    await page.goto(`${base}/restaurant-test/inventory`)
    await expect(page.getByRole('heading', { name: '営業日の基本配分' })).toBeVisible()
    await page.screenshot({ path: info.outputPath('stock.png') })
    await open('基本配分をまとめて変更')
    await change('予約サイト（グルメサイト）', '9')
    await change('当日（ウォークイン）', '4')
    await expect(modal.getByRole('button', { name: '基本配分を保存' })).toBeEnabled()
    const [cancel, save] = await Promise.all([
      modal.getByRole('button', { name: 'キャンセル' }).boundingBox(),
      modal.getByRole('button', { name: '基本配分を保存' }).boundingBox(),
    ])
    expect(save.x).toBeGreaterThanOrEqual(cancel.x + cancel.width)
    await page.screenshot({ path: info.outputPath('stock-standard.png') })
    await modal.getByRole('button', { name: '基本配分を保存' }).click()
    await expect(modal).toHaveCount(0)
    expect(writes[0]).toMatchObject({ scope: 'standard', expectedVersion: 4, allocation: { otaCapacity: 9, lineCapacity: 6, walkInCapacity: 4 } })
    await expect(page.getByTitle('この時間だけ', { exact: true })).toContainText('調整')
    await open('この日の配分を変更')
    await change('当日（ウォークイン）', '3')
    await page.screenshot({ path: info.outputPath('stock-day.png') })
    await modal.getByRole('button', { name: 'この日だけ保存' }).click()
    await expect(modal).toHaveCount(0)
    await expect(page.getByTitle('この時間だけ', { exact: true })).toContainText('調整')
    await open('19:00の配分を変更')
    await expect(modal.getByRole('spinbutton', { name: '当日（ウォークイン）' })).toHaveValue('1')
    await page.screenshot({ path: info.outputPath('stock-slot.png') })
    await modal.getByRole('button', { name: 'この日の配分に戻す' }).click()
    await expect(modal).toHaveCount(0)
    await expect(page.getByTitle('この日だけ', { exact: true })).toContainText('調整')
    expect(writes[2]).toMatchObject({ scope: 'slot', expectedVersion: 6, startsAt: '2026-11-25T10:00:00.000Z', allocation: null })
    await page.reload()
    await expect(page.getByTitle('この日だけ', { exact: true })).toContainText('調整')
  })
}

test('配分の列は1行で、席の位置がそろい、基本配分でない行だけ札が席の右に出る', async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await openFixture(page, { width: 1440, height: 1000, initialGuide: { phase: 'done' } })
  const standard = { otaCapacity: 8, lineCapacity: 6, walkInCapacity: 6 }
  const slot = (id, hour, line, extra) => ({
    id, starts_at: `2026-11-25T${String(hour).padStart(2, '0')}:00:00.000Z`, slot_minutes: 30,
    total_capacity: 30, reserved_count: 0, freeSeats: 30, occupied_seats: 0, occupiedTableIds: [],
    ota_capacity: 8, line_capacity: line, walk_in_capacity: 6, allocationSource: 'standard', ...extra,
  })
  await page.route('**/api/restaurant-test/inventory/day?**', route => route.fulfill({ json: {
    success: true,
    allocation: { version: 4, standard, day: null, hoursStatus: 'open' },
    closures: [],
    data: [slot('s-std', 2, 6), slot('s-day', 3, 12, { allocationSource: 'day' }), slot('s-auto', 4, 0, { auto_line_original: 6 })],
  } }))
  await page.goto(`${base}/restaurant-test/inventory`)
  for (const width of [1440, 1152]) {
    await page.setViewportSize({ width, height: 1000 })
    const rows = page.getByRole('row').filter({ has: page.getByRole('button', { name: /^\d\d:\d\d$/ }) })
    await expect(rows).toHaveCount(3)
    const lineCells = await rows.evaluateAll(list => list.map(row => {
      const cell = row.querySelectorAll('td')[1]
      const seats = cell.querySelector('strong').getBoundingClientRect()
      const badge = cell.querySelector('strong').nextElementSibling
      return { seatsRight: Math.round(seats.right), badgeLeft: badge ? Math.round(badge.getBoundingClientRect().left) : null, badge: badge ? badge.textContent.replace(/（.*）/, '') : null, sameLine: badge ? Math.abs((seats.top + seats.bottom) / 2 - (badge.getBoundingClientRect().top + badge.getBoundingClientRect().bottom) / 2) < 4 : true, cellRight: Math.round(cell.getBoundingClientRect().right), badgeRight: badge ? Math.round(badge.getBoundingClientRect().right) : null, innerTitle: badge ? badge.querySelector('[title]') !== null : false }
    }))
    expect(lineCells.map(c => c.badge)).toEqual([null, '調整', '停止中'])
    expect(new Set(lineCells.map(c => c.seatsRight)).size).toBe(1)
    for (const cell of lineCells) {
      expect(cell.sameLine).toBe(true)
      expect(cell.innerTitle).toBe(false)
      if (cell.badgeLeft !== null) {
        expect(cell.badgeLeft).toBeGreaterThan(cell.seatsRight)
        expect(cell.badgeRight).toBeLessThanOrEqual(cell.cellRight)
      }
    }
    await page.screenshot({ path: info.outputPath(`stock-allocation-${width}.png`) })
  }
})

test('時間帯ごとの在庫表は 1024〜1440px で「卓」見出し・補足「？」・隣列「空き」が重ならず列内に収まる', async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await openFixture(page, { width: 1440, height: 900, initialGuide: { phase: 'done' } })
  await page.addInitScript(() => {
    localStorage.setItem('lh-sidebar-collapsed', '0')
  })
  const standard = { otaCapacity: 0, lineCapacity: 10, walkInCapacity: 0 }
  const slots = Array.from({ length: 24 }, (_, idx) => {
    const minutes = idx * 30
    const utcHour = 2 + Math.floor(minutes / 60)
    const min = minutes % 60
    const startsAt = `2026-11-25T${String(utcHour).padStart(2, '0')}:${String(min).padStart(2, '0')}:00.000Z`
    if (idx === 16) {
      return {
        id: 'slot-1900', starts_at: startsAt, slot_minutes: 30,
        total_capacity: 30, reserved_count: 14, freeSeats: 16, occupied_seats: 14,
        occupiedTableIds: ['tbl-8', 'tbl-1', 'tbl-2', 'tbl-3'],
        ota_capacity: 0, line_capacity: 10, walk_in_capacity: 0, allocationSource: 'day',
      }
    }
    return {
      id: `slot-${idx}`, starts_at: startsAt, slot_minutes: 30,
      total_capacity: 30, reserved_count: 0, freeSeats: 30, occupied_seats: 0, occupiedTableIds: [],
      ota_capacity: 0, line_capacity: 10, walk_in_capacity: 0, allocationSource: 'standard',
    }
  })
  await page.route('**/api/restaurant-test/inventory/day?**', route => route.fulfill({ json: {
    success: true,
    allocation: { version: 4, standard, day: null, hoursStatus: 'open' },
    closures: [],
    data: slots,
  } }))
  await page.goto(`${base}/restaurant-test/inventory`)

  for (const [stepIndex, width] of [1440, 1280, 1152, 1024, 1029, 1024, 1035, 1024, 1040, 1024, 1000, 1440, 1024].entries()) {
    await page.setViewportSize({ width, height: 900 })
    await page.evaluate(() => new Promise(resolve => {
      let frameCount = 0
      const tick = () => (++frameCount >= 12 ? resolve(true) : requestAnimationFrame(tick))
      requestAnimationFrame(tick)
    }))
    const helpButton = page.getByRole('button', { name: '卓の説明', exact: true })
    await expect(helpButton).toBeVisible()
    const metrics = await page.evaluate(() => {
      const helpBtn = document.querySelector('button[aria-label="卓の説明"]')
      const table = helpBtn?.closest('table')
      const frame = table?.parentElement
      const headCells = [...(table?.querySelectorAll('thead > tr > th') ?? [])]
      const bodyCells = [...(table?.querySelectorAll('tbody > tr:first-child > td') ?? [])]
      const tablesTh = headCells[6]
      const freeTh = headCells[7]
      const tablesTd = bodyCells[6]
      const mark = tablesTh?.querySelector('svg[data-help-mark]')
      const textRect = (root) => {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
        while (walker.nextNode()) {
          const node = walker.currentNode
          if (!node.textContent?.trim()) continue
          if (node.parentElement?.closest('[role="note"], .sr-only')) continue
          const range = document.createRange()
          range.selectNodeContents(node)
          return range.getBoundingClientRect()
        }
        return root.getBoundingClientRect()
      }
      const tablesText = textRect(tablesTh)
      const freeText = textRect(freeTh)
      const bodyText = textRect(tablesTd)
      const markBox = mark.getBoundingClientRect()
      const thBox = tablesTh.getBoundingClientRect()
      const freeThBox = freeTh.getBoundingClientRect()
      const tableBox = table.getBoundingClientRect()
      const frameBox = frame.getBoundingClientRect()
      const hitCenter = document.elementFromPoint(markBox.left + markBox.width / 2, markBox.top + markBox.height / 2)
      return {
        tablesTextLeft: Math.round(tablesText.left),
        tablesTextRight: Math.round(tablesText.right),
        bodyTextLeft: Math.round(bodyText.left),
        markLeft: Math.round(markBox.left),
        markRight: Math.round(markBox.right),
        tablesThContentRight: Math.round(thBox.right - (parseFloat(getComputedStyle(tablesTh).paddingRight) || 0)),
        tablesThRight: Math.round(thBox.right),
        freeThLeft: Math.round(freeThBox.left),
        freeTextLeft: Math.round(freeText.left),
        hitIsHelpButton: Boolean(hitCenter && helpBtn?.contains(hitCenter)),
        rightOverflow: Math.round((tableBox.right - frameBox.right) * 100) / 100,
        tableScrollOverflow: (table?.scrollWidth ?? 0) - (frame?.clientWidth ?? 0),
        pageScrollOverflow: document.documentElement.scrollWidth - window.innerWidth,
      }
    })
    // 幅を 1024→1040→1024 と往復しても表の右端が外枠からはみ出さない
    expect(metrics.rightOverflow, `step ${stepIndex} (${width}px)`).toBeLessThanOrEqual(0.5)
    // 見出し「卓」と本文セル（「—」・卓名）の左端がそろう（見出しだけ右へずれない）
    expect(Math.abs(metrics.tablesTextLeft - metrics.bodyTextLeft), `step ${stepIndex} (${width}px)`).toBeLessThanOrEqual(1)
    // 「卓」の右に「？」が重ならず並び、「？」が自列の内容幅（右列間余白の手前）に収まって隣列「空き」と重ならない
    expect(metrics.markLeft, `step ${stepIndex} (${width}px)`).toBeGreaterThanOrEqual(metrics.tablesTextRight + 4)
    expect(metrics.markRight, `step ${stepIndex} (${width}px)`).toBeLessThanOrEqual(metrics.tablesThContentRight)
    expect(metrics.markRight + 10, `step ${stepIndex} (${width}px)`).toBeLessThanOrEqual(metrics.freeTextLeft)
    expect(metrics.hitIsHelpButton, `step ${stepIndex} (${width}px)`).toBe(true)
    expect(metrics.tableScrollOverflow, `step ${stepIndex} (${width}px)`).toBeLessThanOrEqual(1)
    expect(metrics.pageScrollOverflow, `step ${stepIndex} (${width}px)`).toBeLessThanOrEqual(0)
    if (stepIndex < 4) {
      await page.screenshot({ path: info.outputPath(`stock-header-${width}.png`) })
    }
  }

  await page.setViewportSize({ width: 1024, height: 900 })
  const headTip = page.locator('thead').getByRole('note')
  await page.getByRole('button', { name: '卓の説明', exact: true }).click()
  await expect(headTip).toContainText('埋まっている卓を表示します。')
  await page.keyboard.press('Escape')
  await expect(headTip).toHaveCount(0)
})
