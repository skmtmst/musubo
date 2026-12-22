// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RestaurantClosureInput } from '@line-crm/shared'

const fixture = vi.hoisted(() => ({
  previewClosure: vi.fn(),
  createClosure: vi.fn(),
  updateClosure: vi.fn(),
}))

vi.mock('@/lib/restaurant-test-api', () => ({ restaurantTestApi: fixture }))
vi.mock('@/lib/restaurant-google-api', () => ({ restaurantGoogleApi: { proposeClosureHours: vi.fn() } }))

import ClosureDialog from './closure-dialog'

const TABLES = [
  { id: 't1', store_id: 'store-1', code: 'T1', label: 'テーブル1', max_capacity: 4, is_active: 1, min_capacity: 1, seat_type: 'table', floor_x: 0, floor_y: 0, join_group: null },
  { id: 't2', store_id: 'store-1', code: 'T2', label: 'テーブル2', max_capacity: 2, is_active: 1, min_capacity: 1, seat_type: 'table', floor_x: 1, floor_y: 0, join_group: null },
] as unknown as import('@/lib/restaurant-test-api').RestaurantTable[]

function scopeOf(input: RestaurantClosureInput) {
  return JSON.stringify({
    storeId: input.storeId,
    startDate: input.startDate,
    endDate: input.endDate,
    allDay: input.allDay,
    startTime: input.allDay ? null : input.startTime,
    endTime: input.allDay ? null : input.endTime,
    kind: input.kind,
    notifyMedia: Boolean(input.notifyMedia),
    tableIds: input.tableIds ?? [],
  })
}

beforeEach(() => {
  vi.resetAllMocks()
})

afterEach(() => {
  cleanup()
})

describe('臨時休業・貸切ダイアログ：予約0件の保存と日付欄の配置（#4・#17）', () => {
  it('#4 予約0件・媒体0件の日で「この日の予約はありません。」表示後にメモを入力してすぐ押しても保存できる', async () => {
    fixture.previewClosure.mockImplementation(async (_accountId: string, body: RestaurantClosureInput) => ({
      data: {
        reservations: [],
        waitlistCount: 0,
        contactedCount: 0,
        conflicts: [],
        confirmationSnapshot: scopeOf(body),
      },
    }))
    fixture.createClosure.mockImplementation(async (_accountId: string, body: RestaurantClosureInput) => {
      if (body.expectedSnapshot !== scopeOf(body)) {
        throw new Error('confirmation_changed')
      }
      return {
        data: {
          closure: {
            id: 'cl-1231',
            storeId: body.storeId,
            name: body.memo || '臨時休業',
            startDate: body.startDate,
            endDate: body.endDate,
            allDay: body.allDay,
            startTime: body.startTime ?? null,
            endTime: body.endTime ?? null,
            kind: body.kind,
            memo: body.memo ?? null,
            tableIds: body.tableIds ?? [],
            notifyMedia: Boolean(body.notifyMedia),
            createdBy: null,
            createdByName: null,
            createdAt: '',
            updatedAt: '',
            version: 1,
          },
          reservations: [],
          waitlistCount: 0,
          contactedCount: 0,
          conflicts: [],
        },
      }
    })

    const onSaved = vi.fn()
    render(
      <ClosureDialog
        target={{ mode: 'add', day: '2026-12-31' }}
        accountId="acc-1"
        storeId="store-1"
        timezone="Asia/Tokyo"
        today="2026-12-21"
        tables={TABLES}
        reservations={[]}
        media={[]}
        mediaStatus="ready"
        canGoogle={false}
        googleStatus="none"
        onClose={vi.fn()}
        onSaved={onSaved}
      />,
    )

    const dialog = await screen.findByRole('dialog', { name: '臨時休業・貸切を足す' })
    expect(await within(dialog).findByText('この日の予約はありません。')).toBeTruthy()
    expect(fixture.previewClosure).toHaveBeenCalledTimes(1)

    // メモを入力した直後（デバウンス待ちなし）に「この日を閉じる」を押す
    fireEvent.change(within(dialog).getByPlaceholderText('例：設備点検のため'), {
      target: { value: 'QA-1221-test-closure' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'この日を閉じる' }))

    await waitFor(() => expect(fixture.createClosure).toHaveBeenCalledTimes(1))
    expect(fixture.previewClosure).toHaveBeenCalledTimes(1)
    expect(fixture.createClosure).toHaveBeenCalledWith(
      'acc-1',
      expect.objectContaining({
        startDate: '2026-12-31',
        endDate: '2026-12-31',
        memo: 'QA-1221-test-closure',
        notifyMedia: false,
      }),
    )
    expect(within(dialog).queryByText(/予約を確認できませんでした/)).toBeNull()
    expect(onSaved).toHaveBeenCalledTimes(1)
  })

  it('#4 予約確認の応答前に「この日を閉じる」を押した場合、予約0件ならそのまま保存し、重なる予約があれば一覧を出して確認を求める', async () => {
    let resolveFirstPreview!: (value: unknown) => void
    fixture.previewClosure.mockImplementationOnce(() => new Promise((resolve) => { resolveFirstPreview = resolve }))
    fixture.createClosure.mockResolvedValueOnce({
      data: {
        closure: {
          id: 'cl-fast',
          storeId: 'store-1',
          name: '臨時休業',
          startDate: '2026-12-31',
          endDate: '2026-12-31',
          allDay: true,
          startTime: null,
          endTime: null,
          kind: 'temporary_closed',
          memo: null,
          tableIds: [],
          notifyMedia: false,
          createdBy: null,
          createdByName: null,
          createdAt: '',
          updatedAt: '',
          version: 1,
        },
        reservations: [],
        waitlistCount: 0,
        contactedCount: 0,
        conflicts: [],
      },
    })

    const onSaved = vi.fn()
    const first = render(
      <ClosureDialog
        target={{ mode: 'add', day: '2026-12-31' }}
        accountId="acc-1"
        storeId="store-1"
        timezone="Asia/Tokyo"
        today="2026-12-21"
        tables={TABLES}
        reservations={[]}
        media={[]}
        mediaStatus="ready"
        canGoogle={false}
        googleStatus="none"
        onClose={vi.fn()}
        onSaved={onSaved}
      />,
    )

    const dialog = await screen.findByRole('dialog', { name: '臨時休業・貸切を足す' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'この日を閉じる' }))
    resolveFirstPreview({
      data: {
        reservations: [],
        waitlistCount: 0,
        contactedCount: 0,
        conflicts: [],
        confirmationSnapshot: 'snap-zero',
      },
    })
    await waitFor(() => expect(fixture.createClosure).toHaveBeenCalledWith(
      'acc-1',
      expect.objectContaining({ expectedSnapshot: 'snap-zero' }),
    ))
    expect(within(dialog).queryByText(/予約を確認できませんでした/)).toBeNull()
    expect(onSaved).toHaveBeenCalledTimes(1)
    first.unmount()

    // 重なる予約が1件以上見つかった場合は勝手に閉じず、一覧を出して確認を求める
    let resolveSecondPreview!: (value: unknown) => void
    fixture.previewClosure.mockImplementation(() => new Promise((resolve) => { resolveSecondPreview = resolve }))
    render(
      <ClosureDialog
        target={{ mode: 'add', day: '2026-12-25' }}
        accountId="acc-1"
        storeId="store-1"
        timezone="Asia/Tokyo"
        today="2026-12-21"
        tables={TABLES}
        reservations={[]}
        media={[]}
        mediaStatus="ready"
        canGoogle={false}
        googleStatus="none"
        onClose={vi.fn()}
        onSaved={onSaved}
      />,
    )
    const secondDialog = await screen.findByRole('dialog', { name: '臨時休業・貸切を足す' })
    fireEvent.click(within(secondDialog).getByRole('button', { name: 'この日を閉じる' }))
    resolveSecondPreview({
      data: {
        reservations: [
          { id: 'r1', startsAt: '2026-12-25T09:00:00.000Z', endsAt: '2026-12-25T11:00:00.000Z', guestCount: 2, customerName: '山田 花子', customerPhone: null, contacted: false, source: 'line', tableId: 't1', friendId: 'f1', isLineFriend: true },
        ],
        waitlistCount: 0,
        contactedCount: 0,
        conflicts: [],
        confirmationSnapshot: 'snap-has-booking',
      },
    })
    expect(await within(secondDialog).findByText(/この日の予約が 1 件あります/)).toBeTruthy()
    expect(fixture.createClosure).toHaveBeenCalledTimes(1)
  })

  it('#17 はじめの日・おわりの日が横並びで潰れず、左カラムの独立した段として年月日と曜日をすべて出す', async () => {
    fixture.previewClosure.mockResolvedValue({
      data: { reservations: [], waitlistCount: 0, contactedCount: 0, conflicts: [], confirmationSnapshot: 'snap-1' },
    })

    render(
      <ClosureDialog
        target={{ mode: 'add', day: '2026-12-31' }}
        accountId="acc-1"
        storeId="store-1"
        timezone="Asia/Tokyo"
        today="2026-12-21"
        tables={TABLES}
        reservations={[]}
        media={[]}
        mediaStatus="ready"
        canGoogle={false}
        googleStatus="none"
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    )

    const dialog = await screen.findByRole('dialog', { name: '臨時休業・貸切を足す' })
    const summaryColumn = dialog.querySelector('[data-dialog-column="summary"]') as HTMLElement
    const startButton = within(summaryColumn).getByRole('button', { name: 'はじめの日' })
    const endButton = within(summaryColumn).getByRole('button', { name: 'おわりの日' })
    expect(startButton.textContent).toContain('2026年12月31日（木）')
    expect(endButton.textContent).toContain('2026年12月31日（木）')

    // 2列ダイアログの左列内で2つの日付欄と「〜」を1行に横並びさせず、フォーム直下の独立したField段として配置する
    const formStack = summaryColumn.firstElementChild as HTMLElement
    const startField = startButton.closest('[data-field]') ?? startButton.parentElement?.parentElement
    const endField = endButton.closest('[data-field]') ?? endButton.parentElement?.parentElement
    expect(startField?.parentElement).toBe(formStack)
    expect(endField?.parentElement).toBe(formStack)
  })

  it('INV-1 連携サイト読込完了や通知オンオフ切替でnotifyMediaが変わったら、古い確認証跡を使い回さず再確認してから保存する', async () => {
    fixture.previewClosure.mockImplementation(async (_accountId: string, body: RestaurantClosureInput) => ({
      data: {
        reservations: [],
        waitlistCount: 0,
        contactedCount: 0,
        conflicts: [],
        confirmationSnapshot: scopeOf(body),
      },
    }))
    fixture.createClosure.mockImplementation(async (_accountId: string, body: RestaurantClosureInput) => {
      if (body.expectedSnapshot !== scopeOf(body)) {
        throw new Error('confirmation_changed')
      }
      return {
        data: {
          closure: {
            id: 'cl-notify',
            storeId: body.storeId,
            name: '臨時休業',
            startDate: body.startDate,
            endDate: body.endDate,
            allDay: body.allDay,
            startTime: null,
            endTime: null,
            kind: body.kind,
            memo: body.memo ?? null,
            tableIds: [],
            notifyMedia: Boolean(body.notifyMedia),
            createdBy: null,
            createdByName: null,
            createdAt: '',
            updatedAt: '',
            version: 1,
          },
          reservations: [],
          waitlistCount: 0,
          contactedCount: 0,
          conflicts: [],
        },
      }
    })

    const media = [{ code: 'hotpepper', name: 'Hot Pepper グルメ' }]
    const onSaved = vi.fn()
    const view = render(
      <ClosureDialog
        target={{ mode: 'add', day: '2026-12-31' }}
        accountId="acc-1"
        storeId="store-1"
        timezone="Asia/Tokyo"
        today="2026-12-21"
        tables={TABLES}
        reservations={[]}
        media={[]}
        mediaStatus="loading"
        canGoogle={false}
        googleStatus="none"
        onClose={vi.fn()}
        onSaved={onSaved}
      />,
    )

    // 予約サイト読込完了で notifyMedia:true が確定したら、その値で事前確認を取り直す
    view.rerender(
      <ClosureDialog
        target={{ mode: 'add', day: '2026-12-31' }}
        accountId="acc-1"
        storeId="store-1"
        timezone="Asia/Tokyo"
        today="2026-12-21"
        tables={TABLES}
        reservations={[]}
        media={media}
        mediaStatus="ready"
        canGoogle={false}
        googleStatus="none"
        onClose={vi.fn()}
        onSaved={onSaved}
      />,
    )

    const dialog = await screen.findByRole('dialog', { name: '臨時休業・貸切を足す' })
    await waitFor(() => expect(fixture.previewClosure).toHaveBeenLastCalledWith(
      'acc-1',
      expect.objectContaining({ notifyMedia: true }),
    ))

    // 通知チェックを一度オフにして事前確認を完了させた後、オンへ戻して即「この日を閉じる」を押す
    const checkbox = within(dialog).getByRole('checkbox', { name: /Hot Pepper グルメに「閉じる知らせ」を出す/ })
    fireEvent.click(checkbox)
    await waitFor(() => expect(fixture.previewClosure).toHaveBeenLastCalledWith(
      'acc-1',
      expect.objectContaining({ notifyMedia: false }),
    ))

    fireEvent.click(checkbox)
    fireEvent.click(within(dialog).getByRole('button', { name: 'この日を閉じる' }))

    await waitFor(() => expect(fixture.createClosure).toHaveBeenCalledTimes(1))
    const savedBody = fixture.createClosure.mock.calls[0][1] as RestaurantClosureInput
    expect(savedBody.notifyMedia).toBe(true)
    expect(savedBody.expectedSnapshot).toBe(scopeOf(savedBody))
    expect(onSaved).toHaveBeenCalledTimes(1)
  })
})
