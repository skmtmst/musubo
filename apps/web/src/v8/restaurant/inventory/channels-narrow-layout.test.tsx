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

const V8_CHANNEL_TOKENS: Record<string, string> = {
  '--tpl-rs-cell-side': '20px',
  '--tpl-rs-cell-gap': '16px',
  '--tpl-rs-icon-btn': '36px',
  '--tpl-rs-inv-ch-head-h': '40px',
  '--tpl-rs-inv-ch-row-h': '56px',
  '--tpl-rs-inv-ch-name': '202px',
  '--tpl-rs-inv-ch-method': '142px',
  '--tpl-rs-inv-ch-status': '142px',
  '--tpl-rs-inv-ch-today': '62px',
  '--tpl-rs-inv-ch-last': '122px',
  '--tpl-rs-inv-ch-unread': '92px',
  '--tpl-rs-inv-ch-ops': '130px',
  '--tpl-rs-inv-ch-narrow-method': '96px',
  '--tpl-rs-inv-ch-narrow-status': '138px',
  '--tpl-rs-inv-ch-narrow-today': '52px',
  '--tpl-rs-inv-ch-narrow-last': '118px',
  '--tpl-rs-inv-ch-narrow-unread': '92px',
  '--tpl-rs-inv-ch-narrow-ops': '56px',
}

async function measureChannelColumnsAtContainerWidth(html: string, containerPx: number, viewportPx: number) {
  const win = new Window({ width: viewportPx, height: 900 })
  try {
    for (const suffix of ['/data-table.module.css']) {
      const injected = document.querySelector(`style[data-vite-dev-id$="${suffix}"]`)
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
    }
    for (const [key, val] of Object.entries(V8_CHANNEL_TOKENS)) {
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

describe('予約経路の連携表（presentation="channels"）のPC幅収まり（C11）', () => {
  it('1024px幅（表の器713px）で7列すべてと右端の操作「…」ボタンが切れずに収まり、1152・1440幅の列幅は保つ', async () => {
    const { container } = render(<ChannelsBoard accountId="account-1" storeId="store-1" date="2026-10-02" canEdit />)
    await screen.findByText('Hot Pepper グルメ')
    const frame = container.querySelector('[data-table-presentation="channels"]') as HTMLElement
    expect(frame).toBeTruthy()
    expect(frame.querySelector('button[aria-label="Hot Pepper グルメの操作"]')).toBeTruthy()

    // 1) 1024px 画面（左メニュー 240px＋余白を除いた表の親枠 713px）
    const narrowWidths = await measureChannelColumnsAtContainerWidth(frame.outerHTML, 713, 1024)
    const minAutoBudgets = [140, 88, 130, 48, 104, 88, 56]
    const minFixedFloors = [60, 88, 130, 48, 104, 88, 56]

    let fixedTotal = 0
    let autoMinimumTotal = 0
    narrowWidths.forEach((w, index) => {
      if (w.endsWith('px')) {
        const px = Number.parseFloat(w)
        expect(px).toBeGreaterThanOrEqual(minFixedFloors[index])
        fixedTotal += px
      } else {
        autoMinimumTotal += minAutoBudgets[index]
      }
    })
    expect(fixedTotal + autoMinimumTotal).toBeLessThanOrEqual(713)

    // 2) 1152px 画面（表の親枠 841px）と 1440px 画面（表の親枠 1129px）では既存の列幅を保つ
    for (const [containerPx, viewportPx] of [[841, 1152], [1129, 1440]] as const) {
      const wideWidths = await measureChannelColumnsAtContainerWidth(frame.outerHTML, containerPx, viewportPx)
      expect(wideWidths.slice(0, 6)).toEqual(['202px', '142px', '142px', '62px', '122px', '92px'])
      expect(['', 'auto']).toContain(wideWidths[6])
      expect(202 + 142 + 142 + 62 + 122 + 92 + 56).toBeLessThanOrEqual(containerPx)
    }
  })
})
