// @vitest-environment happy-dom
/*
 * #708 監査6: a11y第2弾の受入試験。
 *
 * - 09/16: 種別切替のタブ行が tablist/tab の役割を持ち、
 *   左右の矢印キーでタブ間を移動できる（開くのは Enter/Space/クリック）
 * - 19: /conversions のタブ側と左メニューの選択が一致する
 *   （案件・成果承認などは「成果とアフィリエイト」、成果地点・レポートは「コンバージョン」）
 * - 隠れ動線: 受付枠 /booking/staff/shifts がメニュー上の所属を持つ
 *   （担当者は「自分の勤務」、管理者は「予約設定」）
 * - 10: ウェビナー画面で focus:outline-none に見える置き換え
 *   （focus:ring-*）が無い要素を作らない
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent } from '@testing-library/react'
import { Tabs } from '../components/shared/tabs'
import { menuOwnerForScreen } from '../lib/menu'

vi.mock('next/link', () => ({
  default: ({ children, ...props }: React.ComponentProps<'a'>) => <a {...props}>{children}</a>,
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/webinars',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', selectedAccount: { id: 'acc-1', name: '本店' }, accounts: [{ id: 'acc-1', name: '本店' }], loading: false }),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/staff-role', async (orig) => ({
  ...(await orig<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/lib/use-feature-access', () => ({ useFeatureAccess: () => true, usePermissionAccess: () => true }))
vi.mock('@/components/feature-gate', () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))
vi.mock('@/lib/api', async (orig) => {
  const actual = await orig<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      webinars: {
        ...actual.api.webinars,
        list: vi.fn().mockResolvedValue({ success: true, data: [] }),
      },
      folders: {
        ...actual.api.folders,
        list: vi.fn().mockResolvedValue({ success: true, data: [] }),
      },
    },
  }
})

import WebinarsPage from './webinars/page'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe('#708 タブ行の役割とキー操作（09/16）', () => {
  const renderTabs = async (current = 'b') => {
    const onClick = vi.fn()
    await act(async () => {
      root.render(
        <Tabs
          label="配信の種類"
          items={[
            { label: 'あいさつ', current: current === 'a', onClick },
            { label: 'フォーム', current: current === 'b', onClick },
            { label: '流入別', current: current === 'c', onClick },
          ]}
        />,
      )
    })
    return { onClick }
  }

  it('tablist と tab の役割を持ち、選択中だけ aria-selected', async () => {
    await renderTabs()
    const list = container.querySelector('[role="tablist"]')
    expect(list).not.toBeNull()
    expect(list?.getAttribute('aria-label')).toBe('配信の種類')
    const tabs = [...container.querySelectorAll<HTMLElement>('[role="tab"]')]
    expect(tabs).toHaveLength(3)
    expect(tabs.map((t) => t.getAttribute('aria-selected'))).toEqual(['false', 'true', 'false'])
  })

  it('Tabキーの入口は選択中のタブだけ（roving tabindex）', async () => {
    await renderTabs()
    const tabs = [...container.querySelectorAll<HTMLElement>('[role="tab"]')]
    expect(tabs.map((t) => t.tabIndex)).toEqual([-1, 0, -1])
  })

  it('右矢印で次のタブへフォーカスが移り、左矢印で戻る', async () => {
    await renderTabs()
    const list = container.querySelector<HTMLElement>('[role="tablist"]')!
    const tabs = [...container.querySelectorAll<HTMLElement>('[role="tab"]')]
    tabs[1].focus()
    fireEvent.keyDown(list, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(tabs[2])
    fireEvent.keyDown(list, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(tabs[0]) // 端で回る
    fireEvent.keyDown(list, { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(tabs[2])
    fireEvent.keyDown(list, { key: 'Home' })
    expect(document.activeElement).toBe(tabs[0])
    fireEvent.keyDown(list, { key: 'End' })
    expect(document.activeElement).toBe(tabs[2])
  })

  it('選択中のタブもフォーカスできる（disabled化しない）', async () => {
    await renderTabs()
    const current = container.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')!
    expect(current.tagName).toBe('BUTTON')
    expect((current as HTMLButtonElement).disabled).toBe(false)
    current.focus()
    expect(document.activeElement).toBe(current)
  })
})

describe('#708 画面→左メニューの所属（19・隠れ動線）', () => {
  it('成果とアフィリエイト側のタブは affiliates が選ばれる', () => {
    for (const tab of ['affiliates', 'offers', 'approvals', 'payment']) {
      expect(menuOwnerForScreen('/conversions', `?tab=${tab}`), tab).toEqual(['affiliates'])
    }
  })

  it('コンバージョン側のタブは conversions が選ばれる', () => {
    for (const tab of ['points', 'report']) {
      expect(menuOwnerForScreen('/conversions', `?tab=${tab}`), tab).toEqual(['conversions'])
    }
  })

  it('受付枠は「自分の勤務」を優先し、管理者は「予約設定」へ畳める', () => {
    expect(menuOwnerForScreen('/booking/staff/shifts', '')).toEqual(['booking-own-shifts', 'booking-menus'])
    expect(menuOwnerForScreen('/booking/staff/shifts', '?staff_id=x')).toEqual(['booking-own-shifts', 'booking-menus'])
  })
})

describe('ウェビナーのフォーカス可視性', () => {
  it('実描画したウェビナー画面で focus:outline-none を使う要素は必ず focus:ring-* を伴う', async () => {
    await act(async () => {
      root.render(<WebinarsPage />)
      await Promise.resolve()
    })
    const elements = [...container.querySelectorAll<HTMLElement>('*')]
    expect(elements.length).toBeGreaterThan(0)
    for (const el of elements) {
      const cls = typeof el.className === 'string' ? el.className : ''
      if (!cls.includes('focus:outline-none')) continue
      expect(cls).toMatch(/focus:ring/)
    }
  })
})
