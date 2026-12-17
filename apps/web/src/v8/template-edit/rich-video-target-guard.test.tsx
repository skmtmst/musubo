// @vitest-environment happy-dom
import { getPageAction } from '@/test-utils/page-action'
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({
  accountId: 'acc-1',
  search: '',
  getTemplate: vi.fn(),
  updateTemplate: vi.fn(),
  createAsset: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/templates/rich-video',
  useSearchParams: () => new URLSearchParams(fx.search),
}))
vi.mock('@/components/shared/list-navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/shared/list-navigation')>()),
  useListNavigationRouter: () => ({ push: vi.fn() }),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: fx.accountId, accounts: [{ id: 'acc-1', name: '本店' }], loading: false }),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/staff-role', async (original) => ({ ...(await original<typeof import('@/lib/staff-role')>()), useStaffRole: () => 'owner' }))
vi.mock('@/lib/use-feature-access', () => ({ useFeatureAccess: () => true }))
vi.mock('@/components/shared/toast', () => ({ notifySaved: vi.fn(), notifyToast: vi.fn() }))
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      folders: { ...actual.api.folders, list: vi.fn(async () => ({ success: true, data: [] })) },
      templates: {
        ...actual.api.templates,
        get: (...args: unknown[]) => fx.getTemplate(...args),
        update: (...args: unknown[]) => fx.updateTemplate(...args),
      },
      broadcastMessageAssets: {
        ...actual.api.broadcastMessageAssets,
        create: (...args: unknown[]) => fx.createAsset(...args),
        folders: {
          ...actual.api.broadcastMessageAssets.folders,
          list: vi.fn(async () => ({ success: true, data: [] })),
        },
      },
    },
  }
})

import TemplateEditV8 from './edit'
import TemplateRichVideoEditor from './rich-video'
import { richVideoContent } from './rich-video-core'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const makeTemplate = (id: string, name: string) => ({
  id,
  name,
  accountId: 'acc-1',
  folderId: null,
  category: 'general',
  messageType: 'imagemap',
  publishedVersion: 1,
  draftRevision: 1,
  messageContent: JSON.stringify({
    ...richVideoContent({
      name,
      folderId: '',
      originalContentUrl: 'https://example.com/video.mp4',
      previewImageUrl: 'https://example.com/preview.jpg',
      height: 1040,
      buttonEnabled: true,
      actionLabel: '詳しく見る',
      actionUrl: 'https://example.com/detail',
      altText: '動画が届きました',
    }),
    baseUrl: 'https://example.com/imagemap',
  }),
})

beforeEach(() => {
  vi.clearAllMocks()
  fx.accountId = 'acc-1'
  fx.search = ''
})

afterEach(() => {
  cleanup()
})

describe('リッチビデオ編集の対象切替時の旧データ書き込み防止と対象別ロック保持', () => {
  it('テンプレートAの保存通信中にテンプレートBへ切り替えると読み込み中表示で旧入力の保存を止め、Aへ戻しても通信完了まで二重保存しない', async () => {
    const holdUpdateA = deferred<{ success: boolean; data: unknown }>()
    const holdLoadB = deferred<{ success: boolean; data: unknown }>()
    fx.getTemplate.mockImplementation((targetId: string) => {
      if (targetId === 'rv-a') return Promise.resolve({ success: true, data: makeTemplate('rv-a', '動画A') })
      return holdLoadB.promise
    })
    fx.updateTemplate.mockReturnValue(holdUpdateA.promise)

    const view = render(<TemplateRichVideoEditor id="rv-a" />)
    await screen.findByDisplayValue('動画A')

    fireEvent.click(screen.getAllByRole('button', { name: '保存する' })[0])
    await waitFor(() => expect(fx.updateTemplate).toHaveBeenCalledTimes(1))

    fx.accountId = 'acc-2'
    view.rerender(<TemplateRichVideoEditor id="rv-b" />)
    expect((screen.getAllByRole('button', { name: '保存する' })[0] as HTMLButtonElement).disabled).toBe(true)

    fx.accountId = 'acc-1'
    view.rerender(<TemplateRichVideoEditor id="rv-a" />)
    await screen.findByDisplayValue('動画A')
    await waitFor(() => expect((screen.getAllByRole('button', { name: '保存する' })[0] as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getAllByRole('button', { name: '保存する' })[0])
    expect(fx.updateTemplate).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdLoadB.resolve({ success: true, data: makeTemplate('rv-b', '動画B') })
      holdUpdateA.resolve({ success: true, data: { id: 'rv-a', publishedVersion: 2, draftRevision: 2 } })
      await Promise.resolve()
    })
  })

  it('実際の親入口 TemplateEditV8（key=id）で ?id=rv-a→rv-b→rv-a と切り替えて再マウントされても通信完了まで同じリッチビデオへ二重保存しない', async () => {
    const holdUpdateA = deferred<{ success: boolean; data: unknown }>()
    const holdLoadB = deferred<{ success: boolean; data: unknown }>()
    fx.getTemplate.mockImplementation((targetId: string) => {
      if (targetId === 'rv-a') return Promise.resolve({ success: true, data: makeTemplate('rv-a', '動画A') })
      return holdLoadB.promise
    })
    fx.updateTemplate.mockReturnValue(holdUpdateA.promise)
    fx.search = 'kind=rich_video&id=rv-a'

    const view = render(<TemplateEditV8 />)
    await screen.findByDisplayValue('動画A')
    fireEvent.click(screen.getAllByRole('button', { name: '保存する' })[0])
    await waitFor(() => expect(fx.updateTemplate).toHaveBeenCalledTimes(1))

    fx.search = 'kind=rich_video&id=rv-b'
    view.rerender(<TemplateEditV8 />)

    fx.search = 'kind=rich_video&id=rv-a'
    view.rerender(<TemplateEditV8 />)
    await screen.findByDisplayValue('動画A')
    fireEvent.click(screen.getAllByRole('button', { name: '保存する' })[0])
    expect(fx.updateTemplate).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdLoadB.resolve({ success: true, data: makeTemplate('rv-b', '動画B') })
      holdUpdateA.resolve({ success: true, data: { id: 'rv-a', publishedVersion: 2, draftRevision: 2 } })
      await Promise.resolve()
    })
  })

  it('実際の親入口 TemplateEditV8 でリサーチ（TemplateAssetEditor、key=kind:id）の保存中に id をまたいで戻っても同じアカウントの作成保存を二重送信しない', async () => {
    const holdCreate = deferred<{ success: boolean; data: unknown }>()
    fx.createAsset.mockReturnValue(holdCreate.promise)
    fx.search = 'kind=research&visual=1&id=rs-a'

    const view = render(<TemplateEditV8 />)
    await screen.findByDisplayValue('定期便のご満足度')
    fireEvent.click(screen.getAllByRole('button', { name: '下書きを保存' })[0])
    await waitFor(() => expect(fx.createAsset).toHaveBeenCalledTimes(1))

    fx.search = 'kind=research&visual=1&id=rs-b'
    view.rerender(<TemplateEditV8 />)

    fx.search = 'kind=research&visual=1&id=rs-a'
    view.rerender(<TemplateEditV8 />)
    await screen.findByDisplayValue('定期便のご満足度')
    fireEvent.click(screen.getAllByRole('button', { name: '下書きを保存' })[0])
    expect(fx.createAsset).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdCreate.resolve({ success: true, data: { id: 'rs-a', lineAccountId: 'acc-1', kind: 'research', name: '定期便のご満足度', payload: {}, publishedVersion: 0, draftRevision: 1 } })
      await Promise.resolve()
    })
  })
})
