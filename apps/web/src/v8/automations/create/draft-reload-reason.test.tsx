// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({
  getDraft: vi.fn(),
}))

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'demo' }) }))
vi.mock('@/components/automations/use-common-action-permission', () => ({ useCanManageCommonActions: () => true }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      automations: {
        ...actual.api.automations,
        list: async () => ({ success: true, data: [] }),
        draftResources: async () => ({
          success: true,
          data: { tags: [{ id: 't1', name: '見本のタグ' }], scenarios: [], commonActions: [] },
        }),
        getDraft: fx.getDraft,
      },
    },
  }
})

import { NewAutomationV8 } from './create'

beforeEach(() => {
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/automations/new?draft=demo')
  fx.getDraft.mockReset()
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

it('下書きの取得失敗と読み直し中はフッターの保存・公開ボタンへ理由を渡す', async () => {
  let resolveReload!: (value: {
    success: true
    data: {
      id: string
      draftVersionId: string
      name: string
      description: null
      eventType: 'friend_add'
      triggerConfig: Record<string, never>
      conditions: { operator: 'AND'; rules: never[]; groups: never[] }
      actions: Array<{ id: string; type: 'add_tag'; params: { tagId: string }; onFailure: 'stop' }>
    }
  }) => void

  fx.getDraft
    .mockRejectedValueOnce(new Error('network error'))
    .mockImplementationOnce(() => new Promise((resolve) => { resolveReload = resolve }))

  render(<NewAutomationV8 />)
  const retryButton = await screen.findByRole('button', { name: '下書きをもう一度読み込む' })
  const draftButton = screen.getByRole('button', { name: '下書きを保存' }) as HTMLButtonElement
  const publishButton = screen.getByRole('button', { name: 'つくって動かす' }) as HTMLButtonElement

  expect(draftButton.disabled).toBe(true)
  expect(publishButton.disabled).toBe(true)
  expect(draftButton.getAttribute('aria-description')).toBe(
    '下書きを読み込めませんでした。下の「下書きをもう一度読み込む」で取り直してから保存してください',
  )

  fireEvent.click(retryButton)
  await waitFor(() => {
    expect(draftButton.disabled).toBe(true)
    expect(publishButton.disabled).toBe(true)
    expect(draftButton.getAttribute('aria-description')).toBe('下書きを読み込んでいます')
    expect(draftButton.getAttribute('title')).toBe('下書きを読み込んでいます')
    expect(publishButton.getAttribute('aria-description')).toBe('下書きを読み込んでいます')
    expect(publishButton.getAttribute('title')).toBe('下書きを読み込んでいます')
  })

  await act(async () => {
    resolveReload({
      success: true,
      data: {
        id: 'demo',
        draftVersionId: 'v1',
        name: '見本のルール',
        description: null,
        eventType: 'friend_add',
        triggerConfig: {},
        conditions: { operator: 'AND', rules: [], groups: [] },
        actions: [{ id: 'step1', type: 'add_tag', params: { tagId: 't1' }, onFailure: 'stop' }],
      },
    })
  })
  await waitFor(() => expect(publishButton.disabled).toBe(false))
})
