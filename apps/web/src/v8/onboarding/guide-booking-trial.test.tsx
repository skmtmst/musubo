// @vitest-environment happy-dom
/*
 * はじめにやること「予約の流れを試す」（飲食店）の窓。絵は 1204-1205-guide-a05-first-message.pen。
 *  - 4つの確かめは口の答えをそのまま出し、そろうまで［完了する］は押せない（理由を出す）。
 *  - そろうと［予約を残して完了］［予約を取り消して完了］。取り消すときは予約台帳と同じ口で取り消す。
 *  - 完了メッセージを送れていないときは、その行に札と接続の確認を出す。
 */
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BookingTrialState } from '@/lib/booking-trial-api'

const fixture = vi.hoisted(() => ({ status: vi.fn(), identity: vi.fn(), complete: vi.fn(), updateReservation: vi.fn() }))

vi.mock('@/lib/booking-trial-api', () => ({ bookingTrialApi: { status: fixture.status, identity: fixture.identity, complete: fixture.complete } }))
vi.mock('@/lib/restaurant-test-api', () => ({ restaurantTestApi: { updateReservation: fixture.updateReservation } }))
vi.mock('@/lib/qr-image', () => ({ qrToDataURL: async (text: string) => `data:image/png;base64,${btoa(text)}` }))

import { GuideBookingTrial } from './guide-booking-trial'

function state(patch: Partial<BookingTrialState> & { done?: number } = {}): BookingTrialState {
  const done = patch.done ?? 0
  return {
    accountName: '然カフェ 本店', friendUrl: 'https://line.me/R/ti/p/%40shop', verificationPending: false,
    steps: { friend: done >= 1, booking: done >= 2, notice: done >= 4, ledger: done >= 2 },
    reservation: done >= 2 ? { id: 'r-1', startsAt: '2026-12-10T08:00:00.000Z', guestCount: 2 } : null,
    noticeStalled: false, completed: false, ...patch,
  }
}

const onDone = vi.fn()
const onLater = vi.fn()
const open = () => render(<GuideBookingTrial accountId="acc-1" step={9} total={9} onDone={onDone} onLater={onLater} />)
const row = (name: string) => screen.getByText(name).closest('li') as HTMLElement

beforeEach(() => { fixture.identity.mockResolvedValue({ verificationUrl: 'https://line.me/R/oaMessage/%40shop/?verify' }) })
afterEach(() => { cleanup(); vi.resetAllMocks() })

describe('予約の流れを試す', () => {
  it('友だちになる前：本人確認のリンクを QR にし、4つとも待ち。［完了する］は理由つきで押せない', async () => {
    fixture.status.mockResolvedValue(state())
    open()

    const dialog = await screen.findByRole('dialog', { name: /予約の流れを試す/ })
    expect(within(dialog).getByText('9/9')).toBeTruthy()
    expect(await screen.findByText('0 / 4 できた')).toBeTruthy()
    await waitFor(() => expect(screen.getByAltText('お店のLINEを開くQRコード').getAttribute('src')).toBe(`data:image/png;base64,${btoa('https://line.me/R/oaMessage/%40shop/?verify')}`))
    expect(fixture.identity).toHaveBeenCalledTimes(1)
    for (const name of ['友だち追加', '予約', '完了メッセージ', '予約台帳']) expect(within(row(name)).getByText('待っています')).toBeTruthy()
    expect((screen.getByRole('button', { name: '完了する' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText('友だち追加が済むと押せます')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'あとで' }))
    expect(onLater).toHaveBeenCalled()
  })

  it('予約まで済んだ所：済んだ行は「できた」。台帳の行に［台帳で見る］。完了メッセージ待ちの理由を出す', async () => {
    fixture.status.mockResolvedValue(state({ done: 2 }))
    open()

    expect(await screen.findByText('3 / 4 できた')).toBeTruthy()
    expect(within(row('友だち追加')).getByText('できた')).toBeTruthy()
    expect(within(row('完了メッセージ')).getByText('待っています')).toBeTruthy()
    expect(within(row('予約台帳')).getByRole('link', { name: '台帳で見る' }).getAttribute('href')).toBe('/restaurant-test/reservations')
    expect(screen.getByText('完了メッセージを送ると押せます')).toBeTruthy()
    expect(fixture.identity).not.toHaveBeenCalled()
  })

  it('完了メッセージを送れていないとき：その行に札と［LINEの接続を確認する］', async () => {
    fixture.status.mockResolvedValue(state({ done: 2, noticeStalled: true }))
    open()

    const notice = await waitFor(() => row('完了メッセージ'))
    expect(within(notice).getByText('まだ送れていません')).toBeTruthy()
    expect(within(notice).getByRole('link', { name: /LINEの接続を確認する/ }).getAttribute('href')).toBe('/accounts/detail?id=acc-1')
  })

  it('4つそろうと、予約を取り消して完了できる（完了にしてから、予約台帳と同じ口で取り消す）', async () => {
    fixture.status.mockResolvedValue(state({ done: 4 }))
    fixture.complete.mockResolvedValue(state({ done: 4, completed: true }))
    fixture.updateReservation.mockResolvedValue({ success: true })
    open()

    expect(await screen.findByText('4 / 4 できた')).toBeTruthy()
    expect(screen.getByText('テスト予約')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '完了する' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '予約を取り消して完了' }))

    await waitFor(() => expect(onDone).toHaveBeenCalled())
    expect(fixture.complete).toHaveBeenCalledWith('acc-1', 'cancel')
    expect(fixture.updateReservation).toHaveBeenCalledWith('acc-1', 'r-1', { status: 'cancelled', cancellationReason: 'はじめの設定のテスト予約' })
    expect(fixture.complete.mock.invocationCallOrder[0]).toBeLessThan(fixture.updateReservation.mock.invocationCallOrder[0])
  })

  it('予約を残して完了するときは、予約に触らない', async () => {
    fixture.status.mockResolvedValue(state({ done: 4 }))
    fixture.complete.mockResolvedValue(state({ done: 4, completed: true }))
    open()

    fireEvent.click(await screen.findByRole('button', { name: '予約を残して完了' }))
    await waitFor(() => expect(onDone).toHaveBeenCalled())
    expect(fixture.complete).toHaveBeenCalledWith('acc-1', 'keep')
    expect(fixture.updateReservation).not.toHaveBeenCalled()
  })

  it('取り消しだけ失敗したときは、完了のまま台帳からの取り消しを案内する', async () => {
    fixture.status.mockResolvedValue(state({ done: 4 }))
    fixture.complete.mockResolvedValue(state({ done: 4, completed: true }))
    fixture.updateReservation.mockRejectedValue(new Error('offline'))
    open()

    fireEvent.click(await screen.findByRole('button', { name: '予約を取り消して完了' }))
    expect(await screen.findByText('完了にしましたが、テスト予約を取り消せませんでした。予約台帳から取り消してください。')).toBeTruthy()
    expect(onDone).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '次へ' }))
    expect(onDone).toHaveBeenCalled()
  })
})
