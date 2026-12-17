// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL ||= 'http://worker.test'
  return {
    mediaList: vi.fn(),
    update: vi.fn(),
    videoAsset: vi.fn(),
  }
})

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/webinars/edit',
  useSearchParams: () => new URLSearchParams(''),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    webinarApi: {
      ...actual.webinarApi,
      update: (...args: unknown[]) => fx.update(...args),
      videoAsset: (...args: unknown[]) => fx.videoAsset(...args),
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
  fx.mediaList.mockResolvedValue({ success: true, data: { items: [{ id: 'med-1', filename: 'intro.mp4', kind: 'video' }] } })
  fx.videoAsset.mockResolvedValue({ data: { asset: null } })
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
})
