import { test, expect } from '@playwright/test'
import { routeLocalApi } from './local-api.mjs'

/*
 * 受信箱の会話の頭が、どの幅でもつぶれないことを測る見張り。
 * - 担当の欄は「人の印＋名前（…で省略してよい）」か「人の印だけ（吹き出しで担当：名前）」のどちらか。
 *   名前が1〜2文字だけ見えている形（例：「未」）は通さない。
 * - 頭は横にはみ出さない。
 * - お客さまの情報の出し入れは頭に無く、会話の右端のつまみ。つまみは吹き出しの欄（とスクロールの棒）に重ならない。
 */
const base = process.env.VISUAL_QA_BASE ?? 'http://localhost:3101'
test.beforeEach(routeLocalApi)

const widths = []
for (let width = 1024; width <= 1920; width += 32) widths.push(width)

const cases = [
  { key: '担当あり', friendName: null, operatorId: undefined },
  { key: '未割り当て・長い名前', friendName: '見本 花子（はなこ）ロングネームの見本さん', operatorId: null },
]

async function measure(page) {
  return page.evaluate(() => {
    const head = document.querySelector('[data-inbox-v8="conversation-head"]')
    const op = head?.querySelector('[data-head-operator]')
    const value = op?.querySelector('[data-choice-value]')
    const trigger = op?.querySelector('[data-choice-trigger]')
    const grip = document.querySelector('[data-panel-grip]')
    const scroller = document.querySelector('[data-inbox-thread-scroller]')
    const visible = (el) => { if (!el) return false; const s = getComputedStyle(el); const r = el.getBoundingClientRect(); return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 }
    const fontSize = value ? parseFloat(getComputedStyle(value).fontSize) : 0
    return {
      headOverflow: head ? head.scrollWidth - head.clientWidth : 999,
      iconOnly: op?.hasAttribute('data-operator-icon-only') ?? false,
      valueVisible: visible(value),
      valueShown: value ? Math.min(value.getBoundingClientRect().width, value.clientWidth) : 0,
      valueFull: value ? value.scrollWidth : 0,
      fontSize,
      triggerLabel: trigger?.getAttribute('aria-label') ?? '',
      panelToggleInHead: Boolean(head?.querySelector('[data-inbox-v6="customer-info-toggle"]')),
      grip: grip ? { label: grip.getAttribute('aria-label'), expanded: grip.getAttribute('aria-expanded'), left: grip.getBoundingClientRect().left, top: grip.getBoundingClientRect().top } : null,
      scrollerRight: scroller ? scroller.getBoundingClientRect().right : null,
      scrollerTop: scroller ? scroller.getBoundingClientRect().top : null,
      composerTools: (() => {
        // 返信の上の道具の段（テンプレートを選択・送信の設定・差し込む）。
        const row = document.querySelector('[data-inbox-composer-tools]')
        const box = row?.parentElement?.querySelector('[data-input-field]') ?? row
        const tools = row ? [...row.querySelectorAll('button')] : []
        return {
          found: tools.length,
          compact: row?.hasAttribute('data-tools-compact') ?? false,
          overflow: row ? row.scrollWidth - row.clientWidth : 999,
          boxRight: box ? box.getBoundingClientRect().right : 0,
          buttons: tools.map(b => ({
            right: b.getBoundingClientRect().right,
            name: (b.getAttribute('aria-label') || b.textContent || '').trim(),
            tip: (b.getAttribute('title') || b.getAttribute('aria-describedby') || '').trim(),
            labelShown: [...b.querySelectorAll('span')].some(span => span.textContent?.trim() && span.getBoundingClientRect().width > 2),
          })),
        }
      })(),
    }
  })
}

function check(m, state, where) {
  expect(m.headOverflow, `${where}: 頭が横にはみ出す`).toBeLessThanOrEqual(1)
  expect(m.panelToggleInHead, `${where}: 頭に出し入れのボタンが残っている`).toBe(false)
  if (m.iconOnly) {
    expect(m.valueVisible, `${where}: 印だけなのに名前が見えている`).toBe(false)
    expect(m.triggerLabel, `${where}: 印だけのときは「担当：名前」を伝える`).toMatch(/^担当：.+/)
  } else {
    expect(m.valueVisible, `${where}: 担当の名前が隠れているのに印だけの形でない`).toBe(true)
    // 全部見えているか、少なくとも3文字ぶん見えている（1文字だけ残る形は禁止）。
    expect(m.valueShown, `${where}: 担当の名前が1〜2文字につぶれている`).toBeGreaterThanOrEqual(Math.min(m.valueFull, m.fontSize * 3) - 1)
  }
  const t = m.composerTools
  expect(t.found, `${where}: 返信の上の道具が3つ無い`).toBe(3)
  expect(t.overflow, `${where}: 返信の上の道具の段が横にはみ出す`).toBeLessThanOrEqual(1)
  for (const b of t.buttons) {
    expect(b.right, `${where}: ［${b.name}］が入力欄の右端より右へ出る`).toBeLessThanOrEqual(t.boxRight + 0.5)
    expect(b.name, `${where}: 道具に名前が無い`).not.toBe('')
    // アイコンだけの時も、吹き出しで名前（または押せない理由）が分かる。
    if (t.compact) {
      expect(b.labelShown, `${where}: 畳んだのに［${b.name}］の文字が見えている`).toBe(false)
      expect(b.tip, `${where}: アイコンだけの［${b.name}］に吹き出しが無い`).not.toBe('')
    } else expect(b.labelShown, `${where}: 入る幅なのに［${b.name}］の文字が隠れている`).toBe(true)
  }
  expect(m.grip, `${where}: 会話の右端のつまみが無い`).not.toBeNull()
  expect(m.grip.expanded).toBe(state === 'open' ? 'true' : 'false')
  expect(m.grip.label).toBe(state === 'open' ? 'お客さまの情報を閉じる' : 'お客さまの情報を開く')
  expect(m.grip.left, `${where}: つまみが吹き出しの欄に重なる`).toBeGreaterThanOrEqual(m.scrollerRight - 0.5)
}

for (const c of cases) {
  test(`会話の頭は 1024〜1920px のどの幅でもつぶれない（${c.key}）`, async ({ page }) => {
    test.setTimeout(180000)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.addInitScript(() => {
      localStorage.setItem('lh_selected_account', 'visual-qa-account')
      localStorage.setItem('lh_csrf', 'visual-qa-csrf')
      sessionStorage.setItem('lh_visual_qa_capture', '1')
      sessionStorage.setItem('lh_auth_selection_cleared', '1')
    })
    await page.route(/\/api\/chats\/(?!quick-counts|stats|oldest-unanswered)[^/?]+(\?|$)/, async (route) => {
      if (route.request().method() !== 'GET') return route.fallback()
      const mock = process.env.VISUAL_QA_MOCK
      const url = new URL(route.request().url())
      const res = await route.fetch(mock ? { url: `${mock}${url.pathname}${url.search}` } : undefined)
      const json = await res.json()
      if (json?.data && c.friendName) json.data.friendName = c.friendName
      if (json?.data && c.operatorId !== undefined) { json.data.operatorId = c.operatorId; json.data.operatorName = null }
      await route.fulfill({ json })
    })
    await page.goto(`${base}/chats`, { waitUntil: 'networkidle' })
    await page.getByRole('button', { name: 'Kyohei Yamamoto' }).click()
    const grip = page.locator('[data-panel-grip]')
    await expect(grip).toBeVisible()
    for (const width of widths) {
      await page.setViewportSize({ width, height: 900 })
      for (const state of ['open', 'closed']) {
        if ((await grip.getAttribute('aria-expanded')) !== (state === 'open' ? 'true' : 'false')) await grip.click()
        await expect(grip).toHaveAttribute('aria-expanded', state === 'open' ? 'true' : 'false')
        await page.waitForTimeout(120)
        const m = await measure(page)
        check(m, state, `${width}px・${state === 'open' ? '開' : '閉'}`)
        if (state === 'closed') {
          // 閉じると右の欄は幅ごと無くなる。
          await expect(page.locator('[data-inbox-v4="customer-panel"]')).toHaveCount(0)
        }
      }
    }
    // 会話を動かしても、つまみは同じ高さに留まる。
    const before = (await grip.boundingBox()).y
    await page.locator('[data-inbox-thread-scroller]').evaluate((el) => { el.scrollTop = 0 })
    await page.waitForTimeout(100)
    expect(Math.abs((await grip.boundingBox()).y - before)).toBeLessThan(1)
  })
}
