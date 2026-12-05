import { test, expect } from '@playwright/test'

const base = process.env.VISUAL_QA_BASE ?? 'http://127.0.0.1:13193'
if (!['127.0.0.1', 'localhost'].includes(new URL(base).hostname)) throw new Error('ローカル確認専用です')

const INIT = {
  lh_csrf: 'visual-qa-csrf',
  lh_staff_role: 'owner',
  lh_staff_name: 'K',
  lh_staff_permissions: '[]',
  lh_staff_view_permissions: '[]',
  lh_selected_account: 'visual-qa-account',
  lh_auth_selection_cleared: '1',
  'lh:v8:first-run-popup-dismissed:visual-qa-account': '1',
}

const SETTINGS_ROUTES = [
  { name: '運用状態', path: '/emergency' },
  { name: 'お客さまのデザイン', path: '/settings/customer-look' },
  { name: 'はじめの設定', path: '/getting-started' },
  { name: 'ユーザー管理', path: '/staff' },
  { name: '機能設定', path: '/settings' },
  { name: 'メール・SNS連携', path: '/settings/sns' },
  { name: '予約サイト・グルメ媒体', path: '/settings/booking-media' },
  { name: 'デリバリー連携', path: '/settings/delivery' },
]

for (const width of [1152, 1440]) {
  test(`設定の全画面で題の大きさ・太さ・左端位置が運用状態とそろう ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await page.addInitScript((entries) => {
      for (const [k, v] of entries) localStorage.setItem(k, v)
      try { sessionStorage.setItem('lh_visual_qa_capture', '1') } catch { /* ignore */ }
    }, Object.entries(INIT))
    await page.route('**/api/dashboard/style?*', async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            data: {
              style: 'restaurant',
              styleSelected: true,
              styleMode: 'configured',
              shouldPromptStyleSelection: false,
              version: 1,
              answers: {},
            },
          }),
        })
      } else {
        await route.continue()
      }
    })

    const measured = []
    for (const target of SETTINGS_ROUTES) {
      await page.goto(`${base}${target.path}`, { waitUntil: 'networkidle' })
      const heading = page.locator('[data-template-region="heading"] h1').first()
      await expect(heading, `${target.name} の見出し`).toBeVisible({ timeout: 20000 })
      const info = await page.evaluate(() => {
        const frame = document.querySelector('[data-page-template="settings"]')
        const h = document.querySelector('[data-template-region="heading"] h1')
        const cs = h ? getComputedStyle(h) : null
        const hr = h?.getBoundingClientRect()
        const fr = frame?.getBoundingClientRect()
        return {
          text: h?.textContent?.trim() ?? '',
          fontSize: cs?.fontSize ?? '',
          fontWeight: cs?.fontWeight ?? '',
          lineHeight: cs?.lineHeight ?? '',
          left: hr ? hr.left : -1,
          top: hr ? hr.top : -1,
          leftFromFrame: hr && fr ? hr.left - fr.left : -1,
          hasInlineNav: Boolean(document.querySelector('[data-settings-nav="inline"]')),
        }
      })
      measured.push({ ...target, ...info })
    }

    const baseline = measured[0]
    expect(baseline.name).toBe('運用状態')
    for (const item of measured.slice(1)) {
      expect(item.fontSize, `${item.name} の font-size`).toBe(baseline.fontSize)
      expect(item.fontWeight, `${item.name} の font-weight`).toBe(baseline.fontWeight)
      expect(item.lineHeight, `${item.name} の line-height`).toBe(baseline.lineHeight)
      expect(Math.abs(item.left - baseline.left), `${item.name} の左端位置`).toBeLessThanOrEqual(1)
      expect(Math.abs(item.leftFromFrame - baseline.leftFromFrame), `${item.name} の板内左端位置`).toBeLessThanOrEqual(1)
      expect(item.hasInlineNav, `${item.name} の設定内メニュー`).toBe(true)
    }
  })
}
