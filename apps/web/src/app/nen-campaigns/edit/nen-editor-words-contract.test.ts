// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  settings: vi.fn(),
  formsList: vi.fn(),
  overview: vi.fn(),
  testUsers: vi.fn(),
  updateSetting: vi.fn(),
}))

vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    selectedAccountId: 'account-a',
    selectedAccount: { id: 'account-a', name: 'テスト店舗', displayName: 'テスト店舗', liffId: '1234-liff' },
  }),
}))
vi.mock('@/lib/staff-role', async (original) => ({
  ...await original<typeof import('@/lib/staff-role')>(),
  useStaffRole: () => 'owner',
}))
vi.mock('@/lib/use-insert-token-names', () => ({ useInsertTokenNames: () => ({}) }))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      nenCampaigns: {
        ...actual.api.nenCampaigns,
        settings: mocks.settings,
        overview: mocks.overview,
        updateSetting: mocks.updateSetting,
      },
      forms: { ...actual.api.forms, list: mocks.formsList },
      accountSettings: {
        ...actual.api.accountSettings,
        getTestRecipientLoginUsers: mocks.testUsers,
      },
    },
  }
})

import { ApiError } from '@/lib/api'
import CampaignEdit from '@/v8/nen-campaigns/edit'

const baseSetting = {
  campaignKey: 'review_request',
  label: '口コミのお願い',
  category: 'ec',
  isEnabled: true,
  triggerEvent: 'ec.order.delivered',
  title: 'ご感想をお聞かせください',
  bodyText: 'いつもご利用ありがとうございます',
  delayDays: 7,
  deliveryTime: '11:00',
  buttonLabel: '感想を書く（30秒）',
  buttonUrl: 'https://liff.line.me/1234-liff?action=form&id=form-1',
  imageUrl: '',
  dedupWindowDays: 30,
  excludeFormRespondents: true,
  afterActions: [
    { kind: 'open_form', formId: 'form-1', formName: '口コミフォーム', buttonLabel: '感想を書く（30秒）' },
    { kind: 'award_mileage', amount: 200, trigger: 'form_submitted' },
  ],
  updatedAt: '2026-10-01T00:00:00Z',
}

beforeEach(() => {
  mocks.settings.mockResolvedValue({ success: true, data: [baseSetting] })
  mocks.formsList.mockResolvedValue({
    success: true,
    data: [{ id: 'form-1', name: '口コミフォーム', description: null, isActive: true }],
  })
  mocks.overview.mockResolvedValue({
    success: true,
    data: { jobs: { pending: 0, pendingByCampaign: { review_request: 0 } } },
  })
  mocks.testUsers.mockResolvedValue({ success: true, data: [] })
  mocks.updateSetting.mockResolvedValue({ success: true, data: { updatedAt: '2026-10-02T00:00:00Z' } })
})

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

describe('V8 NEN配信編集の運用者向け文言と保存', () => {
  it('きっかけを日本語で表示し、未対応の複数吹き出し操作を出さず、フォームとマイルを保存する', async () => {
    const { container } = render(React.createElement(CampaignEdit, { campaignKey: 'review_request' }))
    expect(await screen.findByText('注文が届いた')).toBeTruthy()
    expect(container.textContent).not.toContain('ec.order.delivered')
    expect(container.textContent).not.toContain('フォロー配信へ戻る')
    expect(screen.queryByRole('button', { name: '吹き出しを追加する' })).toBeNull()
    expect(screen.queryByRole('button', { name: '差し替える' })).toBeNull()

    expect(screen.getByText('回答フォームを開かせる')).toBeTruthy()
    const mileageSelect = screen.getByRole('button', { name: '回答後にマイルを付ける' })
    fireEvent.click(mileageSelect)
    for (const label of ['50 マイル', '100 マイル', '200 マイル', '300 マイル', '500 マイル', '1,000 マイル']) {
      expect(await screen.findByRole('option', { name: label })).toBeTruthy()
    }
    fireEvent.click(within(screen.getByRole('option', { name: '300 マイル' })).getByRole('button'))

    fireEvent.click(screen.getByRole('button', { name: '配信内容を保存する' }))
    await waitFor(() => expect(mocks.updateSetting).toHaveBeenCalledTimes(1))
    expect(mocks.updateSetting.mock.calls[0][2]).toMatchObject({
      afterActions: [
        { kind: 'open_form', formId: 'form-1' },
        { kind: 'award_mileage', amount: 300, trigger: 'form_submitted' },
      ],
    })
  })

  it('保存失敗時に内部エラー文をそのまま画面へ出さない', async () => {
    mocks.updateSetting.mockRejectedValueOnce(new ApiError(500, 'D1_ERROR internal stack trace'))
    const { container } = render(React.createElement(CampaignEdit, { campaignKey: 'review_request' }))
    fireEvent.click(await screen.findByRole('button', { name: '配信内容を保存する' }))
    await waitFor(() => expect(mocks.updateSetting).toHaveBeenCalledTimes(1))
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(container.textContent).not.toContain('D1_ERROR')
  })
})
