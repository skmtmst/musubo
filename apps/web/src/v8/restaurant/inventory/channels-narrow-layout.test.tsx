// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { Window } from 'happy-dom'
import postcss from 'postcss'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ChannelsBoard from './channels'

vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())

const jsonResponse = (body: unknown) => ({ ok: true, status: 200, json: async () => body })

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (String(url).includes('/inbound-emails')) {
      return jsonResponse({ success: true, data: [], total: 0 })
    }
    if (String(url).includes('/channels')) {
      return jsonResponse({
        success: true,
        data: [
          {
            id: 'media-hp',
            code: 'hotpepper',
            name: 'Hot Pepper グルメ',
            receiveMethod: 'email_forward',
            status: 'receiving',
            todayCount: 9,
            lastReceivedAt: '2026-10-02T18:42:00+09:00',
            unreadableCount: 0,
            daysWithoutReceipt: 0,
            emailImportSupported: true,
            emailImportEnabled: true,
            emailImportVersion: 1,
          },
          {
            id: 'media-rt',
            code: 'retty',
            name: 'Retty',
            receiveMethod: 'email_forward',
            status: 'not_receiving',
            todayCount: 0,
            lastReceivedAt: '2026-09-25T12:10:00+09:00',
            unreadableCount: 0,
            daysWithoutReceipt: 7,
            emailImportSupported: false,
            emailImportEnabled: false,
            emailImportVersion: 0,
          },
        ],
      })
    }
    return jsonResponse({
      success: true,
      data: [{ id: 'a1', storeId: 'store-1', localPart: 'r-sby01', address: 'r-sby01@intake.example.jp', status: 'active', createdAt: '2026-10-01T00:00:00+09:00', revokedAt: null }],
    })
  }))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const EXISTING_V8_TOKENS: Record<string, string> = {
  '--tpl-rs-cell-side': '20px',
  '--tpl-rs-cell-gap': '16px',
  '--tpl-rs-icon-btn': '36px',
  '--tpl-rs-menu-col-allergy': '100px',
  '--tpl-rs-rsv-lc-status': '104px',
  '--tpl-rs-inv-ch-name': '202px',
  '--tpl-rs-inv-ch-method': '142px',
  '--tpl-rs-inv-ch-status': '142px',
  '--tpl-rs-inv-ch-today': '62px',
  '--tpl-rs-inv-ch-last': '142px',
  '--tpl-rs-rsv-lc-source': '134px',
  '--tpl-rs-rsv-lc-time': '122px',
  '--tpl-rs-inv-ch-unread': '92px',
}

async function measureChannelColumnsAtContainerWidth(html: string, containerPx: number, viewportPx: number) {
  const win = new Window({ width: viewportPx, height: 900 })
  try {
    const injected = document.querySelector('style[data-vite-dev-id$="/restaurant/inventory/inventory.module.css"]')
    expect(injected?.textContent).toBeTruthy()
    const parsed = postcss.parse(injected!.textContent!)
    parsed.walkAtRules('layer', (rule) => {
      if (rule.nodes) rule.replaceWith(...rule.nodes)
      else rule.remove()
    })
    parsed.walkAtRules('container', (rule) => {
      const maxMatch = rule.params.match(/\(max-width:\s*(\d+)px\)/)
      if (maxMatch) {
        if (containerPx <= Number(maxMatch[1]) && rule.nodes) rule.replaceWith(...rule.nodes)
        else rule.remove()
      }
    })
    const sheet = win.document.createElement('style')
    sheet.textContent = parsed.toString()
    win.document.head.append(sheet)
    for (const [key, val] of Object.entries(EXISTING_V8_TOKENS)) {
      win.document.documentElement.style.setProperty(key, val)
    }
    win.document.body.innerHTML = html
    const ths = [...win.document.querySelectorAll<HTMLElement>('[data-table-presentation="channels"] thead th')]
    expect(ths).toHaveLength(7)
    return ths.map((th) => win.getComputedStyle(th).width)
  } finally {
    await win.happyDOM.close()
  }
}

describe('予約経路の連携表の狭いPC幅での画面内列幅調整（C11）', () => {
  it('1024px幅（左メニュー開・表の器713px）で全7列と右端の操作「…」が枠内に収まり、どの幅でも時刻と「読めなかった」の数が重ならない', async () => {
    const { container } = render(<ChannelsBoard accountId="account-1" storeId="store-1" date="2026-10-02" canEdit />)
    await screen.findByText('Hot Pepper グルメ')
    const frame = container.querySelector('[data-table-presentation="channels"]') as HTMLElement
    expect(frame).toBeTruthy()
    expect(frame.querySelector('button[aria-label="Hot Pepper グルメの操作"]')).toBeTruthy()

    // 1) 1024px 画面（左メニュー 240px＋余白を除いた表の親枠 713px）
    const narrowWidths = await measureChannelColumnsAtContainerWidth(frame.outerHTML, 713, 1024)
    const minAutoBudgets = [145, 88, 120, 48, 130, 88, 56]
    // 「最後に届いた」は年月日と時刻（約118px）＋次の列とのすき間。
    const minFixedFloors = [60, 88, 120, 48, 130, 88, 56]

    let fixedTotal = 0
    let autoMinimumTotal = 0
    narrowWidths.forEach((w, index) => {
      if (w.startsWith('calc(')) {
        // calc(36px + 20px) のような既存の共通トークン合算を評価
        const nums = [...w.matchAll(/(\d+(?:\.\d+)?)px/g)].map((m) => Number(m[1]))
        const sum = nums.reduce((a, b) => a + b, 0)
        expect(sum).toBeGreaterThanOrEqual(minFixedFloors[index])
        fixedTotal += sum
      } else if (w.endsWith('px')) {
        const px = Number.parseFloat(w)
        expect(px).toBeGreaterThanOrEqual(minFixedFloors[index])
        fixedTotal += px
      } else {
        autoMinimumTotal += minAutoBudgets[index]
      }
    })
    expect(fixedTotal + autoMinimumTotal).toBeLessThanOrEqual(713)

    // 2) 1152px 画面（表の親枠 852px）と 1440px 画面（表の親枠 1140px）では、時刻と件数の間を空けた列幅にする
    for (const [containerPx, viewportPx] of [[852, 1152], [1140, 1440]] as const) {
      const wideWidths = await measureChannelColumnsAtContainerWidth(frame.outerHTML, containerPx, viewportPx)
      expect(wideWidths.slice(0, 6)).toEqual(['202px', '142px', '142px', '62px', '142px', '92px'])
      expect(['', 'auto']).toContain(wideWidths[6])
    }

    // 3) 1115px 画面（表の親枠 815px）と、切り替わりの境目でも、時刻の列と操作の列を狭めすぎない
    for (const containerPx of [815, 840, 841]) {
      const px = (await measureChannelColumnsAtContainerWidth(frame.outerHTML, containerPx, containerPx + 300)).slice(0, 6).map(Number.parseFloat)
      expect(px[4]).toBeGreaterThanOrEqual(130)
      expect(containerPx - px.reduce((total, width) => total + (width || 145), 0)).toBeGreaterThanOrEqual(56)
    }
  })
})
