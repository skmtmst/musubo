// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const net = vi.hoisted(() => ({
  friendsList: vi.fn(),
  testHistory: vi.fn(),
  testRecipients: vi.fn(),
  staffMe: vi.fn(),
  previewSteps: vi.fn(),
}))

vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', accounts: [{ id: 'acc-1', name: '店舗A' }], loading: false }),
}))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      friends: { ...actual.api.friends, list: net.friendsList },
      scenarios: {
        ...actual.api.scenarios,
        testHistory: net.testHistory,
        previewSteps: net.previewSteps,
      },
      accountSettings: { ...actual.api.accountSettings, getTestRecipients: net.testRecipients },
      staff: { ...actual.api.staff, me: net.staffMe },
    },
  }
})

import { TestSendDialog } from './scenario-dialogs'

beforeEach(() => {
  net.friendsList.mockReset().mockResolvedValue({
    success: true,
    data: { items: [{ id: 'f1', displayName: '山田太郎' }], total: 1 },
  })
  net.testHistory.mockReset().mockResolvedValue({ success: true, data: [] })
  net.testRecipients.mockReset().mockResolvedValue({ success: true, data: [{ id: 'f1', displayName: '山田太郎' }] })
  net.staffMe.mockReset().mockResolvedValue({ success: true, data: { id: 's1', name: '担当者', lineFriendId: null } })
  net.previewSteps.mockReset().mockResolvedValue({
    success: true,
    data: [{ stepOrder: 1, messageType: 'text', content: 'こんにちは' }],
  })
})

afterEach(cleanup)

describe('シナリオのテスト送信確認の狭幅・低画面対応', () => {
  it('確認画面はPC幅のみ左余白を取り、低画面でスクロール可能かつ狭い幅で1列に畳む', async () => {
    const { container } = render(
      React.createElement(TestSendDialog, {
        scenarioId: 'sc-1',
        lineAccountId: 'acc-1',
        stepId: null,
        stepLabel: '全通',
        steps: [{ id: 'st-1', stepOrder: 1, displayOrder: 1, timing: '即時', kind: 'テキスト' }],
        onClose: vi.fn(),
      }),
    )

    const friendChoice = await screen.findByText('山田太郎')
    fireEvent.click(friendChoice)

    const confirmBtn = screen.getByRole('button', { name: '内容を確認' })
    await waitFor(() => expect((confirmBtn as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(confirmBtn)

    const overlay = await waitFor(() => {
      const el = container.querySelector('[data-design-node="g2UNV"]') as HTMLElement | null
      expect(el).not.toBeNull()
      return el!
    })

    // 左余白は xl:left-64 でPCメニュー幅のみ取り、全幅の left-64 単独指定にしない
    const overlayClasses = overlay.className.split(/\s+/)
    expect(overlayClasses).toContain('xl:left-64')
    expect(overlayClasses).toContain('overflow-y-auto')
    expect(overlayClasses).not.toContain('left-64')

    // 見出し行は狭い幅で折り返せる
    const heading = screen.getByRole('heading', { name: 'シナリオをテスト送信' })
    const headerBar = heading.parentElement as HTMLElement
    expect(headerBar.className).toContain('flex-wrap')

    // 本文2列は lg 以上のみ2列比とし、固定の inline gridTemplateColumns を使わない
    const grid = overlay.querySelector('.grid') as HTMLElement
    expect(grid.className).toContain('lg:grid-cols-[1.5fr_0.8fr]')
    expect(grid.style.gridTemplateColumns).toBe('')

    // 最終確認ダイアログの外枠は画面高さ連動の上余白と縦スクロールを持つ
    const modal = screen.getByRole('dialog', { name: '選択した1名へ実際に送信しますか？' })
    const modalBackdrop = modal.parentElement as HTMLElement
    expect(modalBackdrop.className).toContain('overflow-y-auto')
    const reactPropsKey = Object.keys(modalBackdrop).find((k) => k.startsWith('__reactProps$'))
    const inlineStyle = reactPropsKey ? (modalBackdrop as unknown as Record<string, { style?: { paddingTop?: string | number } }>)[reactPropsKey]?.style : undefined
    expect(inlineStyle?.paddingTop).toBe('min(265px, 30vh)')
  })
})
