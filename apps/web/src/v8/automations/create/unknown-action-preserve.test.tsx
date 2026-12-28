// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams('draft=draft-unknown'),
}))

vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'account-1' }) }))
vi.mock('@/components/automations/use-common-action-permission', () => ({ useCanManageCommonActions: () => true }))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())

const mockResources = vi.hoisted(() => vi.fn())
const mockGetDraft = vi.hoisted(() => vi.fn())
const mockUpdateDraft = vi.hoisted(() => vi.fn())

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      friends: { ...actual.api.friends, get: vi.fn().mockResolvedValue({ success: true, data: { displayName: '見本 友だち' } }) },
      forms: { ...actual.api.forms, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      automations: {
        ...actual.api.automations,
        list: vi.fn().mockResolvedValue({ success: true, data: [] }),
        audiencePreview: vi.fn().mockResolvedValue({ success: true, data: { matched: 1, total: 1 } }),
        draftResources: mockResources,
        getDraft: mockGetDraft,
        updateDraft: mockUpdateDraft,
      },
    },
  }
})

import { NewAutomationV8 } from './create'

const savedDraft = {
  id: 'draft-unknown',
  draftVersionId: 'ver-1',
  name: '見本：保存済み手順を含むルール',
  description: null,
  eventType: 'friend_add',
  triggerConfig: {},
  conditions: {},
  actions: [
    { id: 'step-1', type: 'add_tag', params: { tagId: 'tag-visit' }, onFailure: 'stop' },
    { id: 'step-2', type: 'future_step', params: { futureKey: 'keep-value' }, onFailure: 'continue' },
    { id: 'step-3', type: 'remove_tag', params: { tagId: 'tag-visit' }, onFailure: 'stop' },
  ],
  commonActionRefs: [],
  commonActionVersions: {},
}

beforeEach(() => {
  document.documentElement.dataset.theme = 'v8'
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/automations/new?draft=draft-unknown')
  mockResources.mockReset().mockResolvedValue({
    success: true,
    data: { tags: [{ id: 'tag-visit', name: '来店' }], scenarios: [], commonActions: [] },
  })
  mockUpdateDraft.mockReset().mockResolvedValue({
    success: true,
    data: { updated: true, draftVersionId: 'ver-2' },
  })
  mockGetDraft.mockReset().mockImplementation(async () => ({
    success: true,
    data: mockUpdateDraft.mock.calls.length
      ? { ...savedDraft, ...mockUpdateDraft.mock.calls.at(-1)![2], draftVersionId: 'ver-2' }
      : savedDraft,
  }))
})

afterEach(() => {
  cleanup()
  delete document.documentElement.dataset.theme
})

describe('オートメーション作成画面の未知・編集対象外の保存済み手順', () => {
  it('未知の手順と編集対象外の手順をメッセージ送信と誤認せず表示し、保存時に種類と引数を保つ', async () => {
    render(<NewAutomationV8 />)

    expect(await screen.findByText('保存した設定を保ちます')).toBeTruthy()
    expect(screen.getByText('タグ「来店」（保存した設定を保ちます）')).toBeTruthy()
    expect(screen.queryByText('送る文面を入れてください')).toBeNull()
    expect(screen.getByText(/タグ「来店」を外します。/)).toBeTruthy()
    // 行の右要約と説明文で同じ文言が2回重ならないこと
    expect(screen.queryAllByText('この手順の種類は表示できません')).toHaveLength(0)

    // 未知の手順を開いても文面入力欄を出さず、保持する説明を出す
    fireEvent.click(screen.getByRole('button', { name: '保存した設定を保ちます' }))
    expect(await screen.findByText('この手順の種類は表示できません。保存した内容はそのまま保ちます。')).toBeTruthy()
    expect(screen.queryByLabelText(/送る文面/)).toBeNull()

    // ルール名を更新して下書きを保存しても、未知・編集対象外の手順の type・params・onFailure が保たれる
    fireEvent.change(screen.getByRole('textbox', { name: /名前/ }), { target: { value: '見本：更新後のルール名' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '下書きを保存' }))
    })
    await waitFor(() => expect(mockUpdateDraft).toHaveBeenCalledTimes(1))
    expect(mockUpdateDraft.mock.calls[0]?.[2]).toMatchObject({
      name: '見本：更新後のルール名',
      actions: [
        { id: 'step-1', type: 'add_tag', params: { tagId: 'tag-visit' }, onFailure: 'stop' },
        { id: 'step-2', type: 'future_step', params: { futureKey: 'keep-value' }, onFailure: 'continue' },
        { id: 'step-3', type: 'remove_tag', params: { tagId: 'tag-visit' }, onFailure: 'stop' },
      ],
    })
  })

  it('文章以外のメッセージと追加項目付きの文章メッセージを書き換えずに保つ', async () => {
    const richDraft = {
      ...savedDraft,
      id: 'draft-unknown',
      name: '見本：画像と通知文つきメッセージ',
      actions: [
        {
          id: 'step-image',
          type: 'send_message',
          params: {
            messageType: 'image',
            content: JSON.stringify({
              originalContentUrl: 'https://example.com/photo.jpg',
              previewImageUrl: 'https://example.com/photo-small.jpg',
            }),
            altText: '季節の写真',
          },
          onFailure: 'stop',
        },
        {
          id: 'step-text',
          type: 'send_message',
          params: {
            messageType: 'text',
            content: 'ご来店ありがとうございます',
            altText: 'お礼の短い通知文',
            extraField: 'keep-extra',
          },
          onFailure: 'continue',
        },
      ],
    }
    mockGetDraft.mockImplementation(async () => ({
      success: true,
      data: mockUpdateDraft.mock.calls.length
        ? { ...richDraft, ...mockUpdateDraft.mock.calls.at(-1)![2], draftVersionId: 'ver-2' }
        : richDraft,
    }))

    render(<NewAutomationV8 />)

    expect(await screen.findByText('文章以外のメッセージ（保存した内容を保ちます）')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /文章以外のメッセージ（保存した内容を保ちます）/ }))
    expect(await screen.findByText('文章以外のメッセージ。保存した内容のまま保ちます。')).toBeTruthy()

    // 文章メッセージ側だけ文面欄が出て編集でき、画像メッセージ側は文面欄を出さない
    fireEvent.click(screen.getByRole('button', { name: /ご来店ありがとうございます/ }))
    const textAreas = await screen.findAllByLabelText(/送る文面/)
    expect(textAreas).toHaveLength(1)
    fireEvent.change(textAreas[0]!, { target: { value: 'いつもご来店ありがとうございます' } })

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '下書きを保存' }))
    })
    await waitFor(() => expect(mockUpdateDraft).toHaveBeenCalledTimes(1))
    expect(mockUpdateDraft.mock.calls[0]?.[2]).toMatchObject({
      actions: [
        {
          id: 'step-image',
          type: 'send_message',
          params: {
            messageType: 'image',
            content: JSON.stringify({
              originalContentUrl: 'https://example.com/photo.jpg',
              previewImageUrl: 'https://example.com/photo-small.jpg',
            }),
            altText: '季節の写真',
          },
          onFailure: 'stop',
        },
        {
          id: 'step-text',
          type: 'send_message',
          params: {
            messageType: 'text',
            content: 'いつもご来店ありがとうございます',
            altText: 'お礼の短い通知文',
            extraField: 'keep-extra',
          },
          onFailure: 'continue',
        },
      ],
    })
  })
})
