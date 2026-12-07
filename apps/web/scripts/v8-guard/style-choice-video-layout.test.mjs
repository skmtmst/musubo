import test from 'node:test'
import assert from 'node:assert/strict'
import { connectGuardBrowser } from './browser-session.mjs'

const SESSION = {
  lh_csrf: 'visual-qa-csrf',
  lh_staff_role: 'owner',
  lh_staff_name: 'K',
  lh_staff_permissions: '[]',
  lh_staff_view_permissions: '[]',
  lh_selected_account: 'visual-qa-account',
}

async function openStyleDialog(browser, { baseUrl, route, width, height, registration = false }) {
  const page = await browser.newPage({ viewport: { width, height }, reducedMotion: 'no-preference' })
  await page.addInitScript(({ session, registration }) => {
    for (const [k, v] of Object.entries(session)) localStorage.setItem(k, v)
    localStorage.setItem('lh_auth_selection_cleared', '1')
    if (registration) {
      sessionStorage.setItem('musubo-registration-style:visual-tenant-1:visual-qa-owner', 'visual-qa-account')
    }
  }, { session: SESSION, registration })

  await page.route('**/api/line-accounts/*/registration-receipt*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: { status: 'confirmed' } }),
    })
  })

  await page.route('**/api/dashboard/style*', async (route) => {
    const url = new URL(route.request().url())
    if (route.request().method() === 'GET' && url.pathname === '/api/dashboard/style') {
      const response = await route.fetch()
      const json = await response.json()
      json.data = { ...json.data, style: 'standard', styleSelected: false, styleMode: 'later' }
      await route.fulfill({ response, body: JSON.stringify(json) })
      return
    }
    await route.continue()
  })

  await page.goto(new URL(route, baseUrl).toString(), { waitUntil: 'domcontentloaded' })
  await page.getByRole('dialog', { name: '使い方のスタイルを選ぶ' }).waitFor({ timeout: 20000 })
  await waitForStyleDialogReady(page)
  return page
}

async function waitForStyleDialogReady(page) {
  await page.waitForFunction(() => {
    const dialog = [...document.querySelectorAll('[role="dialog"]')].find(d => d.textContent?.includes('使い方のスタイルを選ぶ'))
    const video = dialog?.querySelector('video')
    return Boolean(video && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.videoWidth > 0 && video.videoHeight > 0)
  }, undefined, { timeout: 20000 })
  await page.evaluate(async () => {
    await document.fonts.ready
    await Promise.all(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {})))
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
}

async function inspectStyleDialog(page) {
  return page.evaluate(() => {
    const dialog = [...document.querySelectorAll('[role="dialog"]')].find(d => d.textContent?.includes('使い方のスタイルを選ぶ'))
    const content = dialog?.querySelector('[data-dialog-content]')
    const showcase = dialog?.querySelector('[data-style-choice-showcase], [data-style-demo-showcase]')
    const first = showcase?.firstElementChild
    const second = showcase?.children?.[1]
    const video = dialog?.querySelector('video')
    const where = [...(dialog?.querySelectorAll('p') ?? [])].find(p => p.textContent?.includes('あとから変えられます'))
    const cRect = content?.getBoundingClientRect()
    const fRect = first?.getBoundingClientRect()
    const sRect = second?.getBoundingClientRect()
    const vRect = video?.getBoundingClientRect()
    const wRect = where?.getBoundingClientRect()
    const dRect = dialog?.getBoundingClientRect()
    const scale = vRect ? vRect.width / 720 : 0
    const buttons = [...(dialog?.querySelectorAll('button') ?? [])]
      .filter(b => ['このスタイルにする', '詳しく見る', '次へ', '保存する', '前のページ', '次のページ'].includes(b.textContent?.trim() ?? ''))
      .map(b => {
        const r = b.getBoundingClientRect()
        return { text: b.textContent?.trim(), inside: Boolean(dRect && r.top >= dRect.top - 1 && r.bottom <= dRect.bottom + 1) }
      })
    return {
      sideBySide: Boolean(fRect && sRect && fRect.right <= sRect.left + 1 && Math.abs(fRect.top - sRect.top) < 40),
      overflowY: content ? Math.round(content.scrollHeight - content.clientHeight) : -1,
      overflowX: content ? Math.round(content.scrollWidth - content.clientWidth) : -1,
      docOverflowX: Math.round(document.documentElement.scrollWidth - window.innerWidth),
      videoWidth: vRect ? Math.round(vRect.width) : 0,
      videoHeight: vRect ? Math.round(vRect.height) : 0,
      headingPx: Number((22 * scale).toFixed(1)),
      badgePx: Number((13 * scale).toFixed(1)),
      whereInside: Boolean(cRect && wRect && wRect.top >= cRect.top - 1 && wRect.bottom <= cRect.bottom + 1),
      allButtonsInside: buttons.length > 0 && buttons.every(b => b.inside),
      hasKpis: Boolean(dialog?.querySelector('[data-pane="kpis"]')),
    }
  })
}

const isReadableWide = (m) => (
  m.sideBySide &&
  m.overflowY === 0 &&
  m.overflowX === 0 &&
  m.docOverflowX === 0 &&
  m.headingPx >= 14 &&
  m.badgePx >= 8 &&
  m.whereInside &&
  m.allButtonsInside &&
  !m.hasKpis
)

test('スタイル選びの窓は1100px以上で左右に並べて動画文字を読める大きさで1画面に収め、1100px未満は縦に積む', async () => {
  const baseUrl = process.env.V8_GUARD_BASE
  assert.ok(baseUrl, 'V8_GUARD_BASE is required')
  const browser = await connectGuardBrowser()
  try {
    for (const { label, route, registration, checkDetail } of [
      { label: '登録の窓', route: '/accounts/new?resume=visual-qa-account', registration: true, checkDetail: false },
      { label: 'はじめのガイド', route: '/?setup=0&setupReturn=dashboard', registration: false, checkDetail: true },
    ]) {
      for (const { width, height } of [{ width: 1440, height: 900 }, { width: 1152, height: 800 }]) {
        const page = await openStyleDialog(browser, { baseUrl, route, width, height, registration })
        try {
          const metrics = await inspectStyleDialog(page)
          assert.ok(isReadableWide(metrics), `${label} ${width}x${height}: ${JSON.stringify(metrics)}`)
          // 広い幅の左右並びと大きい動画変数を外すと、読める大きさ・左右並びを満たさなくなる。
          const fault = await page.addStyleTag({
            content: '[data-style-choice-showcase] { grid-template-columns: minmax(0, 1fr) !important; grid-template-areas: "can" "frame" "actions" !important; --tpl-style-choice-video-max-h: min(23vh, 210px) !important; }',
          })
          const broken = await inspectStyleDialog(page)
          assert.equal(isReadableWide(broken), false, `${label} ${width}x${height}: 戻した故障を検出できない ${JSON.stringify(broken)}`)
          await fault.evaluate(el => el.remove())
          assert.ok(isReadableWide(await inspectStyleDialog(page)), `${label} ${width}x${height}: 復元後に合格しない`)

          if (checkDetail) {
            await page.getByRole('button', { name: '詳しく見る' }).click()
            await waitForStyleDialogReady(page)
            const detailMetrics = await inspectStyleDialog(page)
            assert.ok(isReadableWide(detailMetrics), `詳しく見る ${width}x${height}: ${JSON.stringify(detailMetrics)}`)
          }
        } finally {
          await page.close()
        }
      }

      const narrow = await openStyleDialog(browser, { baseUrl, route, width: 1024, height: 800, registration })
      try {
        const m = await inspectStyleDialog(narrow)
        assert.equal(m.sideBySide, false, `${label} 1024x800: 1100px未満では縦並びになるべき`)
        assert.equal(m.docOverflowX, 0, `${label} 1024x800: 横はみ出し禁止`)
        assert.equal(m.hasKpis, false, `${label} 1024x800: 数のカードを出さない`)
      } finally {
        await narrow.close()
      }
    }
  } finally {
    await browser.close()
  }
})
