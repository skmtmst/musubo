// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL ||= 'http://worker.test'
  return {
    search: '',
    getWebinar: vi.fn(),
    getEditor: vi.fn(),
    listCtas: vi.fn(),
    mediaList: vi.fn(),
    update: vi.fn(),
    saveEditor: vi.fn(),
    videoAsset: vi.fn(),
    notifications: vi.fn(),
    actions: vi.fn(),
    saveNotifications: vi.fn(),
    testNotifications: vi.fn(),
    previewTestRecipients: vi.fn(),
  }
})

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/webinars/edit',
  useSearchParams: () => new URLSearchParams(fx.search),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', accounts: [{ id: 'acc-1', name: '本店', liffId: 'liff-1' }], loading: false }),
}))
vi.mock('@/lib/staff-role', async (original) => ({
  ...(await original<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    webinarApi: {
      ...actual.webinarApi,
      get: (...args: unknown[]) => fx.getWebinar(...args),
      editor: (...args: unknown[]) => fx.getEditor(...args),
      listCtas: (...args: unknown[]) => fx.listCtas(...args),
      listFolders: vi.fn(async () => ({ data: [] })),
      update: (...args: unknown[]) => fx.update(...args),
      saveEditor: (...args: unknown[]) => fx.saveEditor(...args),
      videoAsset: (...args: unknown[]) => fx.videoAsset(...args),
      notifications: (...args: unknown[]) => fx.notifications(...args),
      actions: (...args: unknown[]) => fx.actions(...args),
      saveNotifications: (...args: unknown[]) => fx.saveNotifications(...args),
      testNotifications: (...args: unknown[]) => fx.testNotifications(...args),
      testNotificationRecipients: (...args: unknown[]) => fx.previewTestRecipients(...args),
    },
    api: {
      ...actual.api,
      media: {
        ...actual.api.media,
        list: (...args: unknown[]) => fx.mediaList(...args),
      },
    },
  }
})

import WebinarEditV8 from './edit'
import VideoPane from './video'
import type { EditContext, WizardChrome } from './types'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const chrome: WizardChrome = {
  title: 'ウェビナーを編集',
  steps: [],
  currentKey: 'video',
  footer: null,
} as unknown as WizardChrome

const makeCtx = (id: string, onWebinarSaved = vi.fn()): EditContext => ({
  webinar: {
    id,
    accountId: 'acc-1',
    title: `見本${id}`,
    slug: `sample-${id}`,
    status: 'draft',
    durationSeconds: 1800,
    videoMediaId: 'med-1',
    videoPrefix: null,
    publicationStartsAt: null,
    publicationEndsAt: null,
    schedule: [],
  },
  editor: {
    version: 1,
    deliveryKind: 'ondemand',
    actionPolicy: { missingResultPolicy: 'retry_next_day' },
  },
  readOnly: false,
  onWebinarSaved,
  onEditorSaved: vi.fn(),
} as unknown as EditContext)

beforeEach(() => {
  vi.clearAllMocks()
  fx.search = ''
  fx.mediaList.mockResolvedValue({ success: true, data: { items: [{ id: 'med-1', filename: 'intro.mp4', kind: 'video' }] } })
  fx.videoAsset.mockResolvedValue({ data: { asset: null } })
  fx.listCtas.mockResolvedValue({ data: { items: [] } })
  fx.saveEditor.mockResolvedValue({ data: { version: 2, deliveryKind: 'on_demand', publicPage: { url: null }, actionPolicy: { missingResultPolicy: 'retry_next_day' } } })
})

afterEach(() => {
  cleanup()
})

describe('ウェビナー動画差し替え窓の対象切替・アンマウント時のロック保持と完了照合', () => {
  it('動画差し替え窓で保存通信中にウェビナーA→B→Aと切り替えても古い完了がBの窓や状態を書き換えず、Aへ戻っても通信完了まで二重保存しない', async () => {
    const holdUpdateA = deferred<{ data: { id: string } }>()
    fx.update.mockReturnValue(holdUpdateA.promise)
    const onSavedA = vi.fn()
    const onSavedB = vi.fn()

    const view = render(<VideoPane ctx={makeCtx('wb-a', onSavedA)} chrome={chrome} onDirtyChange={vi.fn()} registerSave={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: /動画を差し替える|差し替える/ }))
    fireEvent.click(await screen.findByRole('button', { name: '保存する' }))
    await waitFor(() => expect(fx.update).toHaveBeenCalledTimes(1))

    view.rerender(<VideoPane ctx={makeCtx('wb-b', onSavedB)} chrome={chrome} onDirtyChange={vi.fn()} registerSave={vi.fn()} />)
    expect(screen.queryByRole('dialog', { name: '動画を差し替える' })).toBeNull()

    view.rerender(<VideoPane ctx={makeCtx('wb-a', onSavedA)} chrome={chrome} onDirtyChange={vi.fn()} registerSave={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: /動画を差し替える|差し替える/ }))
    fireEvent.click(await screen.findByRole('button', { name: '保存する' }))
    expect(fx.update).toHaveBeenCalledTimes(1)

    view.rerender(<VideoPane ctx={makeCtx('wb-b', onSavedB)} chrome={chrome} onDirtyChange={vi.fn()} registerSave={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: /動画を差し替える|差し替える/ }))
    expect(screen.getByRole('dialog', { name: '動画を差し替える' })).toBeTruthy()

    await act(async () => {
      holdUpdateA.resolve({ data: { id: 'wb-a' } })
      await Promise.resolve()
    })

    expect(screen.getByRole('dialog', { name: '動画を差し替える' })).toBeTruthy()
    expect(onSavedA).not.toHaveBeenCalled()
    expect(onSavedB).not.toHaveBeenCalled()
  })

  it('実際の親ページ WebinarEditV8 で動画差し替え保存中に ?id=wb-a→wb-b（読込中早期 return）→wb-a と戻っても webinarApi.update を2回呼ばない', async () => {
    const holdUpdateA = deferred<{ data: { id: string } }>()
    const holdGetB = deferred<{ data: unknown }>()
    fx.update.mockReturnValue(holdUpdateA.promise)
    fx.getWebinar.mockImplementation((targetId: string) => {
      if (targetId === 'wb-a') {
        return Promise.resolve({
          data: {
            id: 'wb-a',
            accountId: 'acc-1',
            title: '見本wb-a',
            slug: 'sample-wb-a',
            status: 'draft',
            durationSeconds: 1800,
            videoMediaId: 'med-1',
            videoPrefix: null,
            publicationStartsAt: null,
            publicationEndsAt: null,
            schedule: [],
          },
        })
      }
      return holdGetB.promise
    })
    fx.getEditor.mockResolvedValue({
      data: {
        version: 1,
        deliveryKind: 'on_demand',
        viewingCondition: { kind: 'registered', label: '申込者向け' },
        publicPage: { url: null },
        actionPolicy: { missingResultPolicy: 'retry_next_day' },
      },
    })
    fx.search = 'id=wb-a&pane=video'

    const view = render(<WebinarEditV8 />)
    fireEvent.click(await screen.findByRole('button', { name: /動画を差し替える|差し替える/ }))
    fireEvent.click(await screen.findByRole('button', { name: '保存する' }))
    await waitFor(() => expect(fx.update).toHaveBeenCalledTimes(1))

    // ?id=wb-b へ切り替え → get('wb-b') が保留中なので edit.tsx:301 の loading 早期 return を通り VideoPane が破棄される
    fx.search = 'id=wb-b&pane=video'
    view.rerender(<WebinarEditV8 />)
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '動画を差し替える' })).toBeNull())

    // ?id=wb-a へ戻して再マウントされた VideoPane で再度保存を押しても、通信中のロックが残り二重送信しない
    fx.search = 'id=wb-a&pane=video'
    view.rerender(<WebinarEditV8 />)
    fireEvent.click(await screen.findByRole('button', { name: /動画を差し替える|差し替える/ }))
    fireEvent.click(await screen.findByRole('button', { name: '保存する' }))
    expect(fx.update).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdUpdateA.resolve({ data: { id: 'wb-a' } })
      await Promise.resolve()
    })
  })

  it('実際の親ページ WebinarEditV8 の基本設定（BasicPane）でも下書き保存中に ?id=wb-a→wb-b（読込中早期 return）→wb-a と戻っても webinarApi.update を2回呼ばない', async () => {
    const holdUpdateA = deferred<{ data: { id: string } }>()
    const holdGetB = deferred<{ data: unknown }>()
    fx.update.mockReturnValue(holdUpdateA.promise)
    fx.getWebinar.mockImplementation((targetId: string) => {
      if (targetId === 'wb-a') {
        return Promise.resolve({
          data: {
            id: 'wb-a',
            accountId: 'acc-1',
            title: '見本wb-a',
            slug: 'sample-wb-a',
            status: 'draft',
            durationSeconds: 1800,
            videoMediaId: 'med-1',
            videoPrefix: null,
            publicationStartsAt: null,
            publicationEndsAt: null,
            schedule: [],
          },
        })
      }
      return holdGetB.promise
    })
    fx.getEditor.mockResolvedValue({
      data: {
        version: 1,
        deliveryKind: 'on_demand',
        viewingCondition: { kind: 'registered', label: '申込者向け' },
        publicPage: { url: null },
        actionPolicy: { missingResultPolicy: 'retry_next_day' },
      },
    })
    fx.search = 'id=wb-a&pane=basic'

    const view = render(<WebinarEditV8 />)
    fireEvent.change(await screen.findByDisplayValue('見本wb-a'), { target: { value: '見本wb-a改' } })
    fireEvent.click(screen.getAllByRole('button', { name: '下書きを保存' })[0])
    await waitFor(() => expect(fx.update).toHaveBeenCalledTimes(1))

    fx.search = 'id=wb-b&pane=basic'
    view.rerender(<WebinarEditV8 />)
    await waitFor(() => expect(screen.queryByDisplayValue('見本wb-a改')).toBeNull())

    fx.search = 'id=wb-a&pane=basic'
    view.rerender(<WebinarEditV8 />)
    fireEvent.change(await screen.findByDisplayValue('見本wb-a'), { target: { value: '見本wb-a改2' } })
    fireEvent.click(screen.getAllByRole('button', { name: '下書きを保存' })[0])
    expect(fx.update).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdUpdateA.resolve({ data: { id: 'wb-a' } })
      await Promise.resolve()
    })
  })

  it('実際の親ページ WebinarEditV8 の通知設定（NotificationsPane）でテスト送信（runTest）の通信中に ?id=wb-a→wb-b（読込中早期 return）→wb-a と戻っても testNotifications を2回呼ばない', async () => {
    const holdTestSend = deferred<{ data: { sent: number; failed: number } }>()
    const holdGetB = deferred<{ data: unknown }>()
    const initialSettings = {
      registrationEnabled: true,
      dayBeforeEnabled: false,
      dayBeforeTime: '18:00',
      hourBeforeEnabled: false,
      hourBeforeMinutes: 60,
      startEnabled: false,
      missedEnabled: false,
      missedTime: '10:00',
      missedWindowDays: 7,
      completedEnabled: false,
    }
    fx.notifications.mockResolvedValue({ data: { settings: initialSettings, overview: { sent: 0, failed: 0, skipped: 0, skippedReasons: [] }, testSentAt: null } })
    fx.actions.mockResolvedValue({ data: [] })
    fx.previewTestRecipients.mockResolvedValue({ data: { count: 1, recipients: [{ id: 'r1', displayName: '確認者' }], token: 'tok-1', confirmationId: 'conf-1' } })
    fx.testNotifications.mockReturnValue(holdTestSend.promise)
    fx.getWebinar.mockImplementation((targetId: string) =>
      targetId === 'wb-a'
        ? Promise.resolve({ data: { id: 'wb-a', accountId: 'acc-1', title: '見本wb-a', slug: 'sample-wb-a', status: 'draft', durationSeconds: 1800, videoMediaId: 'med-1', videoPrefix: null, publicationStartsAt: null, publicationEndsAt: null, schedule: [] } })
        : holdGetB.promise,
    )
    fx.getEditor.mockResolvedValue({
      data: { version: 1, deliveryKind: 'on_demand', viewingCondition: { kind: 'registered', label: '申込者向け' }, publicPage: { url: null }, actionPolicy: { missingResultPolicy: 'retry_next_day' } },
    })
    fx.search = 'id=wb-a&pane=notifications'

    const view = render(<WebinarEditV8 />)
    fireEvent.click(await screen.findByRole('button', { name: 'テストを送る（全部）' }))
    const dialog1 = await screen.findByRole('dialog')
    const confirmBtn1 = within(dialog1).getByRole('button', { name: /テストを送る|送信する/ })
    await waitFor(() => expect(confirmBtn1.hasAttribute('disabled')).toBe(false))
    fireEvent.click(confirmBtn1)
    await waitFor(() => expect(fx.testNotifications).toHaveBeenCalledTimes(1))

    fx.search = 'id=wb-b&pane=notifications'
    view.rerender(<WebinarEditV8 />)
    await waitFor(() => expect(screen.queryByRole('button', { name: 'テストを送る（全部）' })).toBeNull())

    fx.search = 'id=wb-a&pane=notifications'
    view.rerender(<WebinarEditV8 />)
    fireEvent.click(await screen.findByRole('button', { name: 'テストを送る（全部）' }))
    const dialog2 = await screen.findByRole('dialog')
    const confirmBtn2 = within(dialog2).getByRole('button', { name: /テストを送る|送信する/ })
    await waitFor(() => expect(confirmBtn2.hasAttribute('disabled')).toBe(false))
    fireEvent.click(confirmBtn2)
    expect(fx.testNotifications).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdTestSend.resolve({ data: { sent: 1, failed: 0 } })
      await Promise.resolve()
    })
  })
})
