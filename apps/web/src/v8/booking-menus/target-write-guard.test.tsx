// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BookingPhotoCatalog } from '@line-crm/shared'

const net = vi.hoisted(() => ({
  list: vi.fn(),
  saveMenu: vi.fn(),
  saveStaff: vi.fn(),
  saveStore: vi.fn(),
  media: vi.fn(),
}))

vi.mock('@/lib/api-booking-photos', () => ({ bookingPhotosApi: net }))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      media: {
        ...actual.api.media,
        list: net.media,
        contentUrl: (id: string, a: string) => `/api/media/${id}/content?accountId=${a}`,
      },
    },
  }
})
vi.mock('@/components/shared/toast', () => ({ notifySaved: vi.fn(), notifyToast: vi.fn() }))

import Photos from './photos'
import { V8TabEditContext } from './tabs/shared'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const photo = (id: string) => ({ mediaId: id, url: `https://worker.test/media/${id}/content` })
function makeCatalog(): BookingPhotoCatalog {
  return {
    menus: [{ id: 'm', name: 'カット', version: 4, photo: photo('old') }],
    staff: [],
    store: { id: 'bs', version: 3, photos: { exterior: photo('old'), interior: null, waiting: null }, order: ['exterior', 'interior', 'waiting'] },
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  net.list.mockResolvedValue({ success: true, data: makeCatalog() })
  net.media.mockResolvedValue({ success: true, data: { items: [], total: 0 } })
})

afterEach(() => {
  cleanup()
})

describe('予約写真編集の店切替時の旧データ書き込み防止と対象別ロック保持', () => {
  it('メニュー写真の保存通信中に店を切り替えて元の店へ戻しても通信完了まで同じメニューへ二重保存しない', async () => {
    const holdSave = deferred<{ success: boolean; data: { version: number } }>()
    net.saveMenu.mockReturnValue(holdSave.promise)
    const register = vi.fn()

    const view = render(
      <V8TabEditContext.Provider value={register}>
        <Photos accountId="acc-a" canEditMenus canEditSettings />
      </V8TabEditContext.Provider>,
    )

    fireEvent.click(await screen.findByRole('button', { name: 'カットの写真を外す' }))
    fireEvent.click(screen.getByRole('button', { name: 'カットの写真を保存する' }))
    await waitFor(() => expect(net.saveMenu).toHaveBeenCalledTimes(1))

    view.rerender(
      <V8TabEditContext.Provider value={register}>
        <Photos accountId="acc-b" canEditMenus canEditSettings />
      </V8TabEditContext.Provider>,
    )
    view.rerender(
      <V8TabEditContext.Provider value={register}>
        <Photos accountId="acc-a" canEditMenus canEditSettings />
      </V8TabEditContext.Provider>,
    )

    fireEvent.click(await screen.findByRole('button', { name: 'カットの写真を外す' }))
    fireEvent.click(screen.getByRole('button', { name: 'カットの写真を保存する' }))
    expect(net.saveMenu).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdSave.resolve({ success: true, data: { version: 5 } })
      await Promise.resolve()
    })
  })
})
