import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { connectGuardBrowser } from './browser-session.mjs'
import { mockFetch } from './mock-local.mjs'
import { mockRegistrationResume, registrationAccountId } from './registration-resume-mock.mjs'
import { stubApi } from './speed-budget.mjs'
import { PARITY_INIT } from '../../../../scripts/visual-qa/v8-parity.mjs'
import { styleDashboardMock } from '../../../../scripts/visual-qa/style-dashboard-mock.mjs'

function scanStyleSwitcher() {
  const dialog = document.querySelector('[role="dialog"]'), body = dialog?.querySelector('[data-window-body]'), switcher = dialog?.querySelector('[data-style-switcher]')
  if (!dialog || !body || !switcher) return ['窓・本文・スタイル切り替えが必要']
  const r = switcher.getBoundingClientRect(), br = body.getBoundingClientRect(), dr = dialog.getBoundingClientRect()
  const errors = []
  if (body.contains(switcher)) errors.push('切り替えがスクロールする本文の中にある')
  if (r.top < dr.top || r.bottom > br.top + 1 || r.right > dr.right + 1 || r.left < dr.left - 1) errors.push('切り替えが題の下の固定帯に収まらない')
  if (dialog.scrollWidth > dialog.clientWidth + 1 || document.documentElement.scrollWidth > innerWidth + 1) errors.push('窓の横にはみ出す')
  const content = body.querySelector('[data-step-content]')?.getBoundingClientRect()
  if (content && (content.left < br.left - 1 || content.right > br.right + 1)) errors.push('本文の包みが窓の幅を超える')
  return errors
}

function scanWideFit(primaryActionName) {
  const dialog = document.querySelector('[role="dialog"]')
  const body = dialog?.querySelector('[data-window-body]')
  const showcase = dialog?.querySelector('[data-style-choice-showcase]')
  if (!dialog || !body || !showcase) return ['窓・本文・左右並びの枠が必要']
  const first = showcase.firstElementChild?.getBoundingClientRect()
  const second = showcase.children?.[1]?.getBoundingClientRect()
  const dr = dialog.getBoundingClientRect()
  const br = body.getBoundingClientRect()
  const errors = []
  if (!first || !second || first.right > second.left + 1 || Math.abs(first.top - second.top) >= 40) errors.push('広い幅で「できること」と動画が左右に並んでいない')
  if (body.scrollHeight > body.clientHeight + 1) errors.push(`広い幅の1画面に収まらず縦スクロールが発生している (${body.scrollHeight} > ${body.clientHeight})`)
  for (const label of ['このスタイルにする', '詳しく見る', primaryActionName]) {
    const btn = [...dialog.querySelectorAll('button')].find(b => b.textContent?.trim() === label)
    const r = btn?.getBoundingClientRect()
    if (!r || r.top < dr.top - 1 || r.bottom > dr.bottom + 1 || (body.contains(btn) && (r.top < br.top - 1 || r.bottom > br.bottom + 1))) {
      errors.push(`「${label}」ボタンがスクロールなしで画面内に見えない`)
    }
  }
  const where = [...dialog.querySelectorAll('p')].find(p => p.textContent?.includes('あとから変えられます'))
  const wr = where?.getBoundingClientRect()
  if (!wr || wr.top < br.top - 1 || wr.bottom > br.bottom + 1) errors.push('「あとから変えられます」の注記が1画面内に見えない')
  return errors
}

for (const width of [1152, 1440, 390]) for (const entry of ['setup', 'registration']) test(`style switcher ${entry} ${width}`, async () => {
  styleDashboardMock('PUT', '/api/dashboard/style', new URLSearchParams(), { style: 'standard' })
  const base = process.env.V8_GUARD_BASE || 'http://127.0.0.1:4310', output = join(process.env.V8_GUARD_ARTIFACT_DIR || '/tmp/v8-guard', 'style-switcher', `${entry}-${width}`)
  mkdirSync(output, { recursive: true })
  const initialHeight = width === 390 ? 800 : 1080
  const browser = await connectGuardBrowser(), context = await browser.newContext({ viewport: { width, height: initialHeight }, locale: 'ja-JP' }), page = await context.newPage()
  const errors = [], writes = [], rows = []; let failure = null
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(values => { for (const [key, value] of Object.entries(values)) localStorage.setItem(key, value) }, PARITY_INIT)
  await stubApi(page, async (method, path) => {
    if (method !== 'GET') writes.push({ method, path: new URL(path, base).pathname })
    const response = await (entry === 'registration' ? mockRegistrationResume : mockFetch)(method, path)
    if (new URL(path, base).pathname === '/api/staff/me') { const body = JSON.parse(response.body); body.data.accountScope = 'all'; response.body = JSON.stringify(body) }
    return response
  })
  try {
    const path = entry === 'setup' ? '/?setup=0&setupReturn=accounts' : `/accounts/new?resume=${registrationAccountId}`
    const response = await page.goto(base + path, { waitUntil: 'domcontentloaded' })
    assert.ok(response?.ok(), `${path}: HTTP ${response?.status() ?? '不明'}`)
    const dialog = page.getByRole('dialog', { name: '使い方のスタイルを選ぶ', exact: true })
    await dialog.waitFor()
    const body = dialog.locator('[data-window-body]'), switcher = dialog.locator('[data-style-switcher]')
    await page.waitForFunction(() => (document.querySelector('[role="dialog"] [data-window-body]')?.getAnimations().length ?? 0) === 0)
    await body.evaluate(node => { node.scrollTop = 0 })
    assert.deepEqual(await page.evaluate(scanStyleSwitcher), [])
    await page.screenshot({ animations: 'disabled', path: join(output, 'top.png') })
    const primaryActionName = entry === 'registration' ? '次へ' : '保存する'
    if (width >= 1100) {
      assert.deepEqual(await page.evaluate(scanWideFit, primaryActionName), [])
      // 広い幅では標準高さで1画面に収まるため、高さが狭い画面でスクロール発生時の切り替え固定と先頭戻りを確かめる。
      await page.setViewportSize({ width, height: 560 })
      await page.waitForFunction(() => (document.querySelector('[role="dialog"] [data-window-body]')?.getAnimations().length ?? 0) === 0)
    }
    const before = await switcher.boundingBox()
    await body.evaluate(node => { node.scrollTop = node.scrollHeight })
    assert.ok(await body.evaluate(node => node.scrollTop > 0), '実際に本文の下までスクロールした')
    const below = await switcher.boundingBox()
    assert.ok(Math.abs(before.y - below.y) <= 1 && Math.abs(before.height - below.height) <= 1)
    assert.deepEqual(await page.evaluate(scanStyleSwitcher), [])
    await page.screenshot({ animations: 'disabled', path: join(output, 'bottom.png') })
    if (entry === 'registration') {
      const unavailable = ['サロン', '面談・相談', '教室・レッスン', '標準', 'EC']
      if (width < 640) {
        const trigger = switcher.getByRole('button', { name: '見るスタイル', exact: true })
        await trigger.click()
        for (const name of unavailable) {
          const item = page.getByRole('option', { name, exact: true }).getByRole('button')
          assert.ok(await item.isDisabled(), `${name}は登録時に選べない`)
        }
        await page.keyboard.press('End')
        await page.keyboard.press('Enter')
      } else {
        const group = switcher.getByRole('group', { name: '見るスタイル', exact: true })
        for (const name of unavailable) {
          assert.ok(await group.getByRole('button', { name, exact: true }).isDisabled(), `${name}は登録時に選べない`)
        }
        await group.getByRole('button', { name: '飲食店', exact: true }).press('End')
      }
      await dialog.getByRole('heading', { name: '飲食店でできること', exact: true }).waitFor({ state: 'attached' })
    } else if (width < 640) {
      await switcher.getByRole('button', { name: '見るスタイル', exact: true }).click()
      await page.getByRole('option', { name: /^面談・相談/ }).click()
    } else await switcher.getByRole('group', { name: '見るスタイル', exact: true }).getByRole('button', { name: /^面談・相談/ }).click()
    if (entry === 'setup') {
      await dialog.getByRole('heading', { name: '面談・相談でできること', exact: true }).waitFor({ state: 'attached' })
      assert.equal(await body.evaluate(node => node.scrollTop), 0, 'スタイルを切り替えると本文の先頭に戻る')
    }
    if (width >= 1100) {
      await page.setViewportSize({ width, height: initialHeight })
      await page.waitForFunction(() => (document.querySelector('[role="dialog"] [data-window-body]')?.getAnimations().length ?? 0) === 0)
    }
    assert.deepEqual(writes.filter(write => /\/style$|\/styles$|\/line-accounts$/.test(write.path)), [], '見ているスタイルの切り替えだけでは保存しない')
    const normal = await page.evaluate(scanStyleSwitcher)
    await switcher.evaluate(node => { const marker = document.createElement('span'); marker.dataset.styleSwitcherOriginal = ''; node.before(marker); node.closest('[role="dialog"]').querySelector('[data-window-body]').prepend(node) })
    const broken = await page.evaluate(scanStyleSwitcher)
    assert.ok(broken.length > 0, '切り替えを本文へ戻す故障は赤')
    await page.locator('[data-style-switcher-original]').evaluate(marker => { marker.replaceWith(document.querySelector('[data-style-switcher]')) })
    const restored = await page.evaluate(scanStyleSwitcher)
    assert.deepEqual(restored, [])
    rows.push({ before, below, normal, broken, restored, writes })
    await page.screenshot({ animations: 'disabled', path: join(output, 'restored.png') })
    if (width === 1440) {
      await switcher.getByRole('group', { name: '見るスタイル', exact: true }).getByRole('button', { name: /^飲食店/ }).click()
      const choose = dialog.getByRole('button', { name: 'このスタイルにする', exact: true })
      if (await choose.count()) await choose.click()
      const name = entry === 'registration' ? '次へ' : '保存する'
      await dialog.getByRole('button', { name, exact: true }).click()
      if (entry === 'registration') {
        const completion = page.getByRole('region', { name: '登録完了', exact: true })
        await completion.getByRole('heading', { name: '検証用 LINEを登録しました', exact: true }).waitFor()
        await completion.getByText('@fixture・使い方：飲食店', { exact: true }).waitFor()
      } else {
        await page.waitForURL('**/accounts')
      }
      await dialog.waitFor({ state: 'hidden' })
      assert.equal(await page.getByRole('dialog', { name: '最初のリッチメニューを選ぶ', exact: true }).count(), 0)
      assert.deepEqual(writes.filter(write => write.path === '/api/dashboard/style'), [{ method: 'PUT', path: '/api/dashboard/style' }])
      await page.screenshot({ animations: 'disabled', path: join(output, 'completed.png') })
    }
    assert.deepEqual(errors, [])
  } catch (error) { failure = error.stack ?? String(error); await page.screenshot({ animations: 'disabled', path: join(output, 'failure.png') }); writeFileSync(join(output, 'body.txt'), await page.locator('body').innerText()); throw error }
  finally { styleDashboardMock('PUT', '/api/dashboard/style', new URLSearchParams(), { style: 'standard' }); writeFileSync(join(output, 'summary.json'), JSON.stringify({ width, entry, rows, errors, failure }, null, 2)); await context.close(); await browser.close() }
})
