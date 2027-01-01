// @vitest-environment happy-dom

import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fixture = vi.hoisted(() => ({
  openingHours: vi.fn(),
  reservationsDay: vi.fn(),
  customerSearch: vi.fn(),
  createReservation: vi.fn(),
  customerHistory: vi.fn(),
  servicePeriodBoundary: vi.fn(),
}))

vi.mock('@/lib/restaurant-test-api', () => ({ restaurantTestApi: fixture }))

import { ApiError } from '@/lib/api'
import { at, reservation, snapshotOf, tables } from '../booking-kit/test-data'
import ReservationCreateDialog from './reservation-create-dialog'
import { WALK_IN_NOTE } from './walk-in'

const allOpenHours = Array.from({ length: 7 }, (_, weekday) => ({
  weekday,
  periods: [{ opensAt: '17:00', closesAt: '23:00' }],
}))

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-10T12:00:00+09:00'))
  fixture.openingHours.mockResolvedValue({
    data: { storeId: 'store-1', hours: allOpenHours, version: 1, updatedBy: null, updatedAt: null },
  })
  fixture.reservationsDay.mockResolvedValue({ data: { date: '2026-10-10', reservations: [] } })
  fixture.customerSearch.mockResolvedValue({ data: [] })
  fixture.customerHistory.mockResolvedValue({ data: { visitCount: 0, visits: [] } })
  fixture.createReservation.mockResolvedValue({
    success: true,
    data: { id: 'created-1', tableId: 't2', lineNotice: { sent: true, reason: null } },
  })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('飲食店の共通「予約を入れる」ダイアログ', () => {
  it('同じ電話番号の来店回数を参考に出し、アレルギーの欄には入れない', async () => {
    fixture.customerHistory.mockResolvedValue({ data: { visitCount: 3, visits: [{ id: 'v1', starts_at: at(-10, 18), guest_count: 2, table_label: null, course_name: null, allergy_note: 'えび' }] } })
    render(<ReservationCreateDialog open accountId="account-1" storeId="store-1" staffRole="owner" tables={tables}
      preset={{ date: '2026-10-10', time: '18:30', tableId: 't3' }} onClose={vi.fn()} />)
    const dialog = await screen.findByRole('dialog', { name: '予約を入れる' })
    fireEvent.change(within(dialog).getByLabelText('お名前'), { target: { value: '見本 一郎' } })
    fireEvent.change(within(dialog).getByLabelText('電話番号'), { target: { value: '090-0000-11' } })
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(fixture.customerHistory).not.toHaveBeenCalled()
    fireEvent.change(within(dialog).getByLabelText('電話番号'), { target: { value: '090-0000-1111' } })
    expect(await within(dialog).findByText(/同じ電話番号の来店 3回・前回 .*・前回のアレルギー えび/)).toBeTruthy()
    const submit = within(dialog).getByRole('button', { name: '予約を入れる' })
    await waitFor(() => expect(submit.hasAttribute('disabled')).toBe(false))
    fireEvent.click(submit)
    await waitFor(() => expect(fixture.createReservation).toHaveBeenCalledWith('account-1', expect.objectContaining({ note: null })))
    expect(fixture.createReservation.mock.calls[0][1]).not.toHaveProperty('allergies')
  })

  it('昼の予約にディナーだけのコースを選ぶと注意を出すが、そのまま予約を入れられる', async () => {
    fixture.openingHours.mockResolvedValue({ data: { storeId: 'store-1', hours: allOpenHours.map((day) => ({ ...day, periods: [{ opensAt: '11:00', closesAt: '15:00' }, ...day.periods] })), version: 1, updatedBy: null, updatedAt: null } })
    fixture.servicePeriodBoundary.mockResolvedValue({ data: { storeId: 'store-1', dinnerFromMinute: null, defaultDinnerFromMinute: 900, revision: 0 } })
    const dinner = { id: 'course-d', store_id: 'store-1', kind: 'course', name: '夜のコース', price: 8000, tax_mode: 'included', allergens_json: '[]', service_periods_json: '["dinner"]', duration_minutes: 120, status: 'active' } as const
    render(<ReservationCreateDialog open accountId="account-1" storeId="store-1" staffRole="owner" tables={tables} courses={[dinner]}
      preset={{ date: '2026-10-11', time: '12:00', tableId: 't3' }} onClose={vi.fn()} />)
    const dialog = await screen.findByRole('dialog', { name: '予約を入れる' })
    expect(within(dialog).queryByText(/時間帯のコースです/)).toBeNull()
    fireEvent.click(within(dialog).getByLabelText('コース'))
    fireEvent.click(await screen.findByRole('radio', { name: /夜のコース/ }))
    fireEvent.click(screen.getByRole('button', { name: '選択する' }))
    expect(await within(dialog).findByText(/このコースはディナーの時間帯のコースです/)).toBeTruthy()
    fireEvent.change(within(dialog).getByLabelText('お名前'), { target: { value: '見本 一郎' } })
    const submit = within(dialog).getByRole('button', { name: '予約を入れる' })
    await waitFor(() => expect(submit.hasAttribute('disabled')).toBe(false))
    fireEvent.click(submit)
    await waitFor(() => expect(fixture.createReservation).toHaveBeenCalledWith('account-1', expect.objectContaining({ courseId: 'course-d' })))
  })

  it('空いた卓が無い理由は、時間の欄の下に1回だけ出す。人数を減らすと消えて入れられる', async () => {
    render(<ReservationCreateDialog open accountId="account-1" storeId="store-1" staffRole="owner" tables={tables}
      preset={{ date: '2026-10-11', time: '18:00' }} onClose={vi.fn()} />)
    const dialog = await screen.findByRole('dialog', { name: '予約を入れる' })
    await waitFor(() => expect(fixture.reservationsDay).toHaveBeenCalled())
    fireEvent.change(within(dialog).getByLabelText('お名前'), { target: { value: '見本 一郎' } })
    const time = within(dialog).getByLabelText('時間'), guests = within(dialog).getByLabelText('人数')
    fireEvent.change(guests, { target: { value: '99' } })
    for (const leave of [false, true]) {
      if (leave) { fireEvent.blur(guests); fireEvent.blur(time) }
      await waitFor(() => expect(document.getElementById('rc-time-error')?.textContent).toContain('空いた卓がありません'))
      expect(dialog.textContent!.split('空いた卓がありません').length - 1).toBe(1)
      expect([...dialog.querySelectorAll('[aria-description]')].filter((el) => el.getAttribute('aria-description')!.includes('空いた卓'))).toEqual([])
      expect(time.getAttribute('aria-describedby')).toContain('rc-time-error')
      expect(within(dialog).getByRole('button', { name: '予約を入れる' }).hasAttribute('disabled')).toBe(true)
    }
    fireEvent.change(guests, { target: { value: '2' } })
    await waitFor(() => expect(within(dialog).getByRole('button', { name: '予約を入れる' }).hasAttribute('disabled')).toBe(false))
    expect(dialog.textContent).not.toContain('空いた卓がありません')
  })

  it('店内メモはお客さまのご要望と分けて送り、メモだけ書いた時も閉じる前に確かめる', async () => {
    const onClose = vi.fn()
    render(<ReservationCreateDialog open accountId="account-1" storeId="store-1" staffRole="owner" tables={tables}
      preset={{ date: '2026-10-10', time: '18:30', tableId: 't3' }} onClose={onClose} />)
    const dialog = await screen.findByRole('dialog', { name: '予約を入れる' })
    fireEvent.change(within(dialog).getByLabelText('店内メモ'), { target: { value: ' 窓側を希望 ' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'キャンセル' }))
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.click(await screen.findByRole('button', { name: /続ける|編集を続ける|戻る/ }))
    fireEvent.change(within(dialog).getByLabelText('お名前'), { target: { value: '見本 一郎' } })
    const submit = within(dialog).getByRole('button', { name: '予約を入れる' })
    await waitFor(() => expect(submit.hasAttribute('disabled')).toBe(false))
    fireEvent.click(submit)
    await waitFor(() => expect(fixture.createReservation).toHaveBeenCalledWith('account-1', expect.objectContaining({ note: null, staffMemo: '窓側を希望' })))
  })

  it('保存の途中で親が窓を閉じても、次に開いたときは入力も「閉じる」も使える', async () => {
    let finish: (value: { lineFailed: boolean }) => void = () => undefined
    const onSubmit = vi.fn(() => new Promise<{ lineFailed: boolean }>((resolve) => { finish = resolve }))
    const onClose = vi.fn()
    const view = (open: boolean) => (
      <ReservationCreateDialog open={open} accountId="account-1" storeId="store-1" staffRole="owner" tables={tables}
        preset={{ date: '2026-10-10', time: '18:30', tableId: 't3' }} onClose={onClose} onSubmit={onSubmit} />
    )
    const { rerender } = render(view(true))
    const first = await screen.findByRole('dialog', { name: '予約を入れる' })
    fireEvent.change(within(first).getByLabelText('お名前'), { target: { value: '山田 太郎' } })
    const submit = within(first).getByRole('button', { name: '予約を入れる' })
    await waitFor(() => expect(submit.hasAttribute('disabled')).toBe(false))
    fireEvent.click(submit)
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))

    rerender(view(false))
    await act(async () => { finish({ lineFailed: false }) })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '予約を入れる' })).toBeNull())
    rerender(view(true))

    const second = await screen.findByRole('dialog', { name: '予約を入れる' })
    expect(second.getAttribute('aria-busy')).toBeNull()
    expect(within(second).queryByText('処理中…')).toBeNull()
    fireEvent.click(within(second).getByRole('button', { name: '閉じる' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('公開コースを選ぶと、そのコースと所要時間を保存する', async () => {
    const menu = snapshotOf().menuItems[0]
    render(<ReservationCreateDialog open accountId="account-1" storeId="store-1" staffRole="owner" tables={tables}
      courses={[{ ...menu, id: 'course-90', store_id: 'store-1', kind: 'course', name: '季節のコース', price: 3000, duration_minutes: 90, status: 'active' }]}
      preset={{ date: '2026-10-10', time: '18:30', tableId: 't3' }} onClose={vi.fn()} />)
    const dialog = await screen.findByRole('dialog', { name: '予約を入れる' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'コース' }))
    const picker = await screen.findByRole('dialog', { name: 'コースを選ぶ' })
    fireEvent.click(within(picker).getByRole('radio', { name: '季節のコース 3,000円' }))
    fireEvent.click(within(picker).getByRole('button', { name: '選択する' }))
    fireEvent.change(within(dialog).getByLabelText('お名前'), { target: { value: 'QA-1209-予約' } })
    const submit = within(dialog).getByRole('button', { name: '予約を入れる' })
    await waitFor(() => expect(submit.hasAttribute('disabled')).toBe(false))
    fireEvent.click(submit)
    await waitFor(() => expect(fixture.createReservation).toHaveBeenCalledWith('account-1', expect.objectContaining({
      courseId: 'course-90', startsAt: '2026-10-10T09:30:00.000Z', endsAt: '2026-10-10T11:00:00.000Z',
    })))
  })

  it('空きマスから渡された日にち・時間・卓を初期値に入れ、そのまま保存できる', async () => {
    const onSaved = vi.fn()
    render(
      <ReservationCreateDialog
        open
        accountId="account-1"
        storeId="store-1"
        storeName="渋谷店"
        staffRole="owner"
        tables={tables}
        preset={{ date: '2026-10-10', time: '18:30', tableId: 't3' }}
        onClose={vi.fn()}
        onSaved={onSaved}
      />,
    )

    const dialog = await screen.findByRole('dialog', { name: '予約を入れる' })
    await waitFor(() => expect((within(dialog).getByLabelText('時間') as HTMLInputElement).value).toBe('18 : 30'))
    expect(within(dialog).getByRole('button', { name: '卓' }).parentElement?.querySelector('[data-choice-value]')?.textContent).toBe('T3・4人卓')

    fireEvent.change(within(dialog).getByLabelText('お名前'), { target: { value: '山田 太郎' } })
    fireEvent.change(within(dialog).getByLabelText('電話番号'), { target: { value: '090-1234-5678' } })

    const submit = within(dialog).getByRole('button', { name: '予約を入れる' })
    await waitFor(() => expect(submit.hasAttribute('disabled')).toBe(false))
    fireEvent.click(submit)

    await waitFor(() => {
      expect(fixture.createReservation).toHaveBeenCalledWith('account-1', {
        storeId: 'store-1',
        source: 'phone',
        entryPoint: null,
        customerName: '山田 太郎',
        customerPhone: '09012345678',
        lineUid: null,
        guestCount: 2,
        startsAt: '2026-10-10T09:30:00.000Z',
        endsAt: '2026-10-10T11:30:00.000Z',
        tableId: 't3',
        note: null,
        notifyLine: false,
      })
    })
    expect(onSaved).toHaveBeenCalledWith({ lineFailed: false })
  })

  it('経路で「来店（ウォークイン）」「その他」を選ぶと対応する source とメモで保存する', async () => {
    const { rerender } = render(
      <ReservationCreateDialog
        open
        accountId="account-1"
        storeId="store-1"
        staffRole="staff"
        tables={tables}
        preset={{ date: '2026-10-10', time: '19:00' }}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    )

    const dialog = await screen.findByRole('dialog', { name: '予約を入れる' })
    await waitFor(() => expect(fixture.reservationsDay).toHaveBeenCalled())

    fireEvent.click(within(dialog).getByRole('button', { name: '来店（ウォークイン）' }))
    fireEvent.change(within(dialog).getByLabelText('お名前'), { target: { value: '鈴木 一郎' } })
    const submit = within(dialog).getByRole('button', { name: '予約を入れる' })
    await waitFor(() => expect(submit.hasAttribute('disabled')).toBe(false))
    fireEvent.click(submit)

    await waitFor(() => {
      expect(fixture.createReservation).toHaveBeenCalledWith(
        'account-1',
        expect.objectContaining({
          source: 'manual',
          entryPoint: null,
          note: WALK_IN_NOTE,
          customerName: '鈴木 一郎',
          notifyLine: false,
        }),
      )
    })

    fixture.createReservation.mockClear()
    rerender(
      <ReservationCreateDialog
        open
        accountId="account-1"
        storeId="store-1"
        staffRole="staff"
        tables={tables}
        preset={{ date: '2026-10-10', time: '19:30', route: 'other' }}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    )

    fireEvent.change(within(dialog).getByLabelText('お名前'), { target: { value: '高橋 花子' } })
    await waitFor(() => expect(within(dialog).getByRole('button', { name: '予約を入れる' }).hasAttribute('disabled')).toBe(false))
    fireEvent.click(within(dialog).getByRole('button', { name: '予約を入れる' }))

    await waitFor(() => {
      expect(fixture.createReservation).toHaveBeenCalledWith(
        'account-1',
        expect.objectContaining({
          source: 'manual',
          entryPoint: 'other',
          note: null,
          customerName: '高橋 花子',
        }),
      )
    })
  })

  /* 押せる保存：名前が空でも押せ、押すと入れずに名前の欄を赤くして移る。 */
  it('予約を入れる：名前が空でも押せ、押すと入れずに「保存できません」と名前の赤枠を出して名前へ移る', async () => {
    render(<ReservationCreateDialog open accountId="account-1" storeId="store-1" staffRole="owner" tables={tables} preset={{ date: '2026-10-10', time: '18:00' }} onClose={vi.fn()} onSaved={vi.fn()} />)
    const dialog = await screen.findByRole('dialog', { name: '予約を入れる' })
    const submit = within(dialog).getByRole('button', { name: '予約を入れる' }) as HTMLButtonElement
    await waitFor(() => expect(submit.disabled).toBe(false))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 40)) })
    fireEvent.click(submit)
    expect(fixture.createReservation).not.toHaveBeenCalled()
    const missingLine = dialog.querySelector('[role="alert"][data-missing-input]')
    expect(missingLine?.textContent).toBe('保存できません。お名前を入れてください。')
    expect(missingLine?.parentElement?.hasAttribute('data-dialog-actions')).toBe(true)
    expect(submit.parentElement?.contains(missingLine!)).toBe(false)
    const name = within(dialog).getByLabelText('お名前')
    await waitFor(() => expect(name.getAttribute('aria-invalid')).toBe('true'))
    await waitFor(() => expect(document.activeElement).toBe(name))
  })

  it('閲覧のみの権限やロック理由がある時は主ボタンをロックし、APIを呼ばない', async () => {
    render(
      <ReservationCreateDialog
        open
        accountId="account-1"
        storeId="store-1"
        staffRole="viewer"
        tables={tables}
        preset={{ date: '2026-10-10', time: '18:00' }}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    )

    const dialog = await screen.findByRole('dialog', { name: '予約を入れる' })
    fireEvent.change(within(dialog).getByLabelText('お名前'), { target: { value: '閲覧 テスト' } })
    const submit = within(dialog).getByRole('button', { name: '予約を入れる' })
    expect(submit.getAttribute('aria-disabled')).toBe('true')
    expect(submit.hasAttribute('data-permission-locked')).toBe(true)
    fireEvent.click(submit)
    expect(fixture.createReservation).not.toHaveBeenCalled()
  })

  it('必須欄の未入力や選んだ卓の定員超過では保存せず、欄に理由を表示する', async () => {
    const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(() => {})

    render(
      <ReservationCreateDialog
        open
        accountId="account-1"
        storeId="store-1"
        staffRole="owner"
        tables={tables}
        preset={{ date: '2026-10-10', time: '18:00', tableId: 't1' }}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    )

    const dialog = await screen.findByRole('dialog', { name: '予約を入れる' })
    await waitFor(() => expect(fixture.reservationsDay).toHaveBeenCalled())
    fireEvent.change(within(dialog).getByLabelText('人数'), { target: { value: '4' } })
    const nameInput = within(dialog).getByLabelText('お名前')
    fireEvent.submit(nameInput.closest('form')!)

    await waitFor(() => expect(document.getElementById('rc-name-error')?.textContent).toBe('お名前を入れてください。'))
    expect(within(dialog).getByText(/選んだ卓はこの時間・人数では使えません/)).toBeTruthy()
    expect(fixture.createReservation).not.toHaveBeenCalled()
    scroll.mockRestore()
  })

  it('保存APIが失敗しても入力した名前・電話番号を残し、窓内にエラー理由を表示する', async () => {
    fixture.createReservation.mockRejectedValueOnce(new ApiError(409, 'synthetic', 'opening_hours_unconfigured'))
    const snap = snapshotOf({ reservations: [], reservationTotal: 0 })

    render(
      <ReservationCreateDialog
        open
        accountId="account-1"
        storeId="store-1"
        staffRole="owner"
        tableDefinition={{ accountId: 'account-1', snapshot: snap }}
        tables={tables}
        preset={{ date: '2026-10-10', time: '18:00' }}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    )

    const dialog = await screen.findByRole('dialog', { name: '予約を入れる' })
    const nameInput = within(dialog).getByLabelText('お名前') as HTMLInputElement
    const phoneInput = within(dialog).getByLabelText('電話番号') as HTMLInputElement
    fireEvent.change(nameInput, { target: { value: '保持 確認' } })
    fireEvent.change(phoneInput, { target: { value: '080-1111-2222' } })

    const submit = within(dialog).getByRole('button', { name: '予約を入れる' })
    await waitFor(() => expect(submit.hasAttribute('disabled')).toBe(false))
    fireEvent.click(submit)

    expect(await within(dialog).findByText('営業時間が未設定のため予約できません。営業時間を確認してください。')).toBeTruthy()
    expect(nameInput.value).toBe('保持 確認')
    expect(phoneInput.value).toBe('080-1111-2222')
  })

  it('営業時間・日別予約の取得失敗時は再読み込みボタンから復帰できる', async () => {
    fixture.openingHours.mockRejectedValueOnce(new Error('network'))
    fixture.reservationsDay.mockRejectedValueOnce(new Error('network'))

    render(
      <ReservationCreateDialog
        open
        accountId="account-1"
        storeId="store-1"
        staffRole="owner"
        tables={tables}
        preset={{ date: '2026-10-10', time: '18:00' }}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    )

    const dialog = await screen.findByRole('dialog', { name: '予約を入れる' })
    fireEvent.click(await within(dialog).findByRole('button', { name: '営業時間を再読み込み' }))
    fireEvent.click(await within(dialog).findByRole('button', { name: '予約を再読み込み' }))

    await waitFor(() => expect(within(dialog).queryByText('営業時間を読み込めませんでした。')).toBeNull())
    await waitFor(() => expect(within(dialog).queryByText('この日の予約を読み込めませんでした。')).toBeNull())
  })

  it('1名カウンターや最低人数のある個室の空きマスから開いた時は、その卓に収まる初期人数に合わせる', async () => {
    const customTables = [
      ...tables,
      { id: 'c1', store_id: 'store-1', code: 'C1', label: 'カウンター', seat_type: 'counter' as const, min_capacity: 1, max_capacity: 1, floor_x: 0, floor_y: 0, join_group: null, is_active: 1 },
    ]
    render(
      <ReservationCreateDialog
        open
        accountId="account-1"
        storeId="store-1"
        staffRole="owner"
        tables={customTables}
        preset={{ date: '2026-10-10', time: '17:00', tableId: 'c1' }}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    )

    const dialog = await screen.findByRole('dialog', { name: '予約を入れる' })
    await waitFor(() => expect((within(dialog).getByLabelText('人数') as HTMLInputElement).value).toBe('1'))
    expect(within(dialog).getByRole('button', { name: '卓' }).parentElement?.querySelector('[data-choice-value]')?.textContent).toBe('C1・1人卓')
  })

  it('卓の一覧に空いていない卓も灰色・選択不可で理由付きで出し、空いている卓はコード・人数で選べる', async () => {
    fixture.reservationsDay.mockResolvedValue({
      data: {
        date: '2026-10-10',
        reservations: [reservation('r-t1', { table_id: 't1', starts_at: at(0, 18), ends_at: at(0, 20) })],
      },
    })

    render(
      <ReservationCreateDialog
        open
        accountId="account-1"
        storeId="store-1"
        staffRole="owner"
        tables={tables}
        preset={{ date: '2026-10-10', time: '18:00' }}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    )

    const dialog = await screen.findByRole('dialog', { name: '予約を入れる' })
    await waitFor(() => expect(fixture.reservationsDay).toHaveBeenCalled())

    const trigger = within(dialog).getByRole('button', { name: '卓' })
    const selectedText = () => trigger.parentElement?.querySelector('[data-choice-value]')?.textContent
    fireEvent.click(trigger)

    const picker = await screen.findByRole('dialog', { name: '卓を選ぶ' })
    const t1Radio = within(picker).getByRole('radio', { name: 'T1・2人卓' }) as HTMLInputElement
    expect(t1Radio.disabled).toBe(true)
    const t1Card = t1Radio.closest('label')!
    expect(t1Card.getAttribute('data-disabled')).toBe('true')
    expect(t1Card.textContent).toContain('この時間は別の予約があります')
    fireEvent.click(t1Radio)
    expect(selectedText()).toBe('自動で入れる（空いている卓）')

    const t2Radio = within(picker).getByRole('radio', { name: 'T2・2人卓' }) as HTMLInputElement
    expect(t2Radio.disabled).toBe(false)
    fireEvent.click(t2Radio)
    fireEvent.click(within(picker).getByRole('button', { name: '選択する' }))
    expect(selectedText()).toBe('T2・2人卓')
  })

  it('選んだ卓が予約と重なる時は欄の下に理由と空いている卓の札を出し、日にち・時間・人数を変えると可否を読み直す', async () => {
    fixture.reservationsDay.mockImplementation(async (_accountId: string, _storeId: string, reqDate: string) => ({
      data: {
        date: reqDate,
        reservations: reqDate === '2026-10-10'
          ? [reservation('r-day1-t1', { table_id: 't1', starts_at: '2026-10-10T09:00:00.000Z', ends_at: '2026-10-10T11:00:00.000Z' })]
          : [reservation('r-day2-t2', { table_id: 't2', starts_at: '2026-10-11T11:30:00.000Z', ends_at: '2026-10-11T13:30:00.000Z' })],
      },
    }))

    render(
      <ReservationCreateDialog
        open
        accountId="account-1"
        storeId="store-1"
        staffRole="owner"
        tables={tables}
        preset={{ date: '2026-10-10', time: '18:00', tableId: 't1' }}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    )

    const dialog = await screen.findByRole('dialog', { name: '予約を入れる' })
    await waitFor(() => expect(within(dialog).getByText('T1 はこの時間に別の予約があります')).toBeTruthy())

    const trigger = within(dialog).getByRole('button', { name: '卓' })
    expect(trigger.getAttribute('aria-invalid')).toBe('true')
    const heading = within(dialog).getByText('空いている卓')
    const peer = within(dialog).getByText('お名前')
    expect(heading.tagName).toBe(peer.tagName)
    expect(heading.className).toBe(peer.className)
    expect(heading.parentElement?.textContent).not.toContain('任意')
    expect(within(dialog).getByRole('button', { name: 'T2・2人卓' })).toBeTruthy()

    // 人数を4名に変えると、2人卓は候補から外れ、個室A・8人卓と4人卓が候補に出る
    fireEvent.change(within(dialog).getByLabelText('人数'), { target: { value: '4' } })
    await waitFor(() => expect(within(dialog).queryByRole('button', { name: 'T2・2人卓' })).toBeNull())
    expect(within(dialog).getByRole('button', { name: 'T3・4人卓' })).toBeTruthy()
    expect(within(dialog).getByRole('button', { name: '個室A・8人卓' })).toBeTruthy()

    // 人数を2名に戻し、時間を20:30に変えるとT1が空くため重複案内が消える
    fireEvent.change(within(dialog).getByLabelText('人数'), { target: { value: '2' } })
    const timeInput = within(dialog).getByLabelText('時間')
    fireEvent.focus(timeInput)
    fireEvent.change(timeInput, { target: { value: '20:30' } })
    fireEvent.blur(timeInput)
    await waitFor(() => expect(within(dialog).queryByText('T1 はこの時間に別の予約があります')).toBeNull())
    expect(within(dialog).queryByText('空いている卓')).toBeNull()

    // T2・2人卓を選んで日にちを翌日に変えると、翌日の予約を読み直してT2の重複と空き卓T1・2人卓を示す
    const selectedText = () => trigger.parentElement?.querySelector('[data-choice-value]')?.textContent
    fireEvent.click(trigger)
    const picker = await screen.findByRole('dialog', { name: '卓を選ぶ' })
    fireEvent.click(within(picker).getByRole('radio', { name: 'T2・2人卓' }))
    fireEvent.click(within(picker).getByRole('button', { name: '選択する' }))
    expect(selectedText()).toBe('T2・2人卓')

    fireEvent.click(within(dialog).getByRole('button', { name: /日にち/ }))
    const dateDialog = await screen.findByRole('dialog', { name: '日付を選ぶ' })
    fireEvent.click(within(dateDialog).getByRole('button', { name: /10月11日/ }))
    fireEvent.click(within(dateDialog).getByRole('button', { name: '確定' }))

    await waitFor(() => expect(fixture.reservationsDay).toHaveBeenCalledWith('account-1', 'store-1', '2026-10-11'))
    await waitFor(() => expect(within(dialog).getByText('T2 はこの時間に別の予約があります')).toBeTruthy())
    fireEvent.click(within(dialog).getByRole('button', { name: 'T1・2人卓' }))
    expect(selectedText()).toBe('T1・2人卓')
    expect(within(dialog).queryByText('T2 はこの時間に別の予約があります')).toBeNull()
  })

  it('保存時にサーバーが卓の重複を返した時も欄の下に理由と空いている卓の札を出し、札から選び直して保存できる', async () => {
    const onSaved = vi.fn()
    fixture.createReservation
      .mockRejectedValueOnce(new ApiError(409, '重複', 'table_conflict'))
      .mockResolvedValueOnce({
        success: true,
        data: { id: 'created-2', tableId: 't2', lineNotice: { sent: false, reason: null } },
      })

    render(
      <ReservationCreateDialog
        open
        accountId="account-1"
        storeId="store-1"
        staffRole="owner"
        tables={tables}
        preset={{ date: '2026-10-10', time: '18:00', tableId: 't1' }}
        onClose={vi.fn()}
        onSaved={onSaved}
      />,
    )

    const dialog = await screen.findByRole('dialog', { name: '予約を入れる' })
    await waitFor(() => expect(fixture.reservationsDay).toHaveBeenCalled())
    const nameInput = within(dialog).getByLabelText('お名前') as HTMLInputElement
    fireEvent.change(nameInput, { target: { value: '佐藤 次郎' } })

    const submit = within(dialog).getByRole('button', { name: '予約を入れる' })
    await waitFor(() => expect(submit.hasAttribute('disabled')).toBe(false))
    fireEvent.click(submit)

    expect(await within(dialog).findByText('T1 はこの時間に別の予約があります')).toBeTruthy()
    expect(within(dialog).getByRole('button', { name: '卓' }).getAttribute('aria-invalid')).toBe('true')
    expect(nameInput.value).toBe('佐藤 次郎')

    fireEvent.click(within(dialog).getByRole('button', { name: 'T2・2人卓' }))
    await waitFor(() => expect(within(dialog).queryByText('T1 はこの時間に別の予約があります')).toBeNull())
    await waitFor(() => expect(submit.hasAttribute('disabled')).toBe(false))
    fireEvent.click(submit)

    await waitFor(() => {
      expect(fixture.createReservation).toHaveBeenLastCalledWith(
        'account-1',
        expect.objectContaining({
          customerName: '佐藤 次郎',
          tableId: 't2',
        }),
      )
    })
    expect(onSaved).toHaveBeenCalledWith({ lineFailed: false })
  })

  it('選んだ卓が重なり他に空いている卓が1つもない時は空き卓なしの文言を出す', async () => {
    fixture.reservationsDay.mockResolvedValue({
      data: {
        date: '2026-10-10',
        reservations: tables
          .filter((t) => t.is_active)
          .map((t, idx) => reservation(`r-full-${idx}`, { table_id: t.id, starts_at: at(0, 18), ends_at: at(0, 20) })),
      },
    })

    render(
      <ReservationCreateDialog
        open
        accountId="account-1"
        storeId="store-1"
        staffRole="owner"
        tables={tables}
        preset={{ date: '2026-10-10', time: '18:00', tableId: 't1' }}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    )

    const dialog = await screen.findByRole('dialog', { name: '予約を入れる' })
    expect(await within(dialog).findByText('T1 はこの時間に別の予約があります')).toBeTruthy()
    expect(dialog.textContent).toContain('この時間に空いている卓はありません')
  })

  it('経路「その他」での保存失敗時も選択と入力を残して再試行でき、閲覧のみでは送信しない', async () => {
    const onSaved = vi.fn()
    fixture.createReservation
      .mockRejectedValueOnce(new ApiError(500, '一時的な通信失敗'))
      .mockResolvedValueOnce({
        success: true,
        data: { id: 'created-other', tableId: 't2', lineNotice: { sent: false, reason: null } },
      })

    const { rerender } = render(
      <ReservationCreateDialog
        open
        accountId="account-1"
        storeId="store-1"
        staffRole="staff"
        tables={tables}
        preset={{ date: '2026-10-10', time: '19:00' }}
        onClose={vi.fn()}
        onSaved={onSaved}
      />,
    )

    const dialog = await screen.findByRole('dialog', { name: '予約を入れる' })
    await waitFor(() => expect(fixture.reservationsDay).toHaveBeenCalled())

    const otherBtn = within(dialog).getByRole('button', { name: 'その他' })
    fireEvent.click(otherBtn)
    expect(otherBtn.getAttribute('aria-pressed')).toBe('true')

    const nameInput = within(dialog).getByLabelText('お名前') as HTMLInputElement
    fireEvent.change(nameInput, { target: { value: 'その他 再試行' } })

    const submit = within(dialog).getByRole('button', { name: '予約を入れる' })
    await waitFor(() => expect(submit.hasAttribute('disabled')).toBe(false))
    fireEvent.click(submit)

    await waitFor(() => expect(fixture.createReservation).toHaveBeenCalledTimes(1))
    expect(otherBtn.getAttribute('aria-pressed')).toBe('true')
    expect(nameInput.value).toBe('その他 再試行')
    expect(onSaved).not.toHaveBeenCalled()

    // 再試行で source=manual, entryPoint=other のまま保存成功する
    await waitFor(() => expect(submit.hasAttribute('disabled')).toBe(false))
    fireEvent.click(submit)
    await waitFor(() => {
      expect(fixture.createReservation).toHaveBeenLastCalledWith(
        'account-1',
        expect.objectContaining({
          source: 'manual',
          entryPoint: 'other',
          customerName: 'その他 再試行',
        }),
      )
    })
    expect(onSaved).toHaveBeenCalledWith({ lineFailed: false })

    // 閲覧のみでは「その他」初期指定でもロックされ API を呼ばない
    fixture.createReservation.mockClear()
    rerender(
      <ReservationCreateDialog
        open
        accountId="account-1"
        storeId="store-1"
        staffRole="viewer"
        tables={tables}
        preset={{ date: '2026-10-10', time: '19:30', route: 'other' }}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    )
    const viewerSubmit = within(dialog).getByRole('button', { name: '予約を入れる' })
    expect(viewerSubmit.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(viewerSubmit)
    expect(fixture.createReservation).not.toHaveBeenCalled()
  })

  /* 押せる保存：名前が空の間は押せ、押すと入れずに「保存できません」を1行出す。卓の重なりの文は卓の欄の下1か所だけ。 */
  it('卓が重なった時は理由の文を卓の欄の下1か所だけに出し、入力不足は押した後の「保存できません」1行で伝える', async () => {
    fixture.reservationsDay.mockResolvedValue({
      data: {
        date: '2026-10-10',
        reservations: [
          reservation('r-busy-t1', { table_id: 't1', starts_at: at(0, 18), ends_at: at(0, 20) }),
        ],
      },
    })

    render(
      <ReservationCreateDialog
        open
        accountId="account-1"
        storeId="store-1"
        staffRole="owner"
        tables={tables}
        preset={{ date: '2026-10-10', time: '18:00', tableId: 't1' }}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    )

    const dialog = await screen.findByRole('dialog', { name: '予約を入れる' })
    await waitFor(() => expect(within(dialog).getByText('T1 はこの時間に別の予約があります')).toBeTruthy())

    const submit = within(dialog).getByRole('button', { name: '予約を入れる' }) as HTMLButtonElement
    const footer = dialog.querySelector('[data-window-actions]') as HTMLElement
    const tableError = dialog.querySelector('#rc-table-error') as HTMLElement

    // お名前が未入力の間は押せ、押すと入れずにボタン下へ「保存できません。お名前を入れてください。」1行だけが出る（卓重複の文は卓欄の下1か所のみ）
    expect(submit.disabled).toBe(false)
    expect(tableError.textContent).toBe('T1 はこの時間に別の予約があります')
    expect(within(footer).queryByRole('status')).toBeNull()
    fireEvent.click(submit)
    expect(fixture.createReservation).not.toHaveBeenCalled()
    expect(within(footer).getByRole('alert').textContent).toBe('保存できません。お名前を入れてください。')
    expect(within(dialog).getByLabelText('お名前').getAttribute('aria-invalid')).toBe('true')
    expect(within(dialog).getAllByText(/この時間に別の予約があります/)).toHaveLength(1)

    // お名前を入力して必須項目が揃った後も、卓重複の理由は卓欄の下1か所だけに出てボタンの下には重複しない
    fireEvent.change(within(dialog).getByLabelText('お名前'), { target: { value: '山田 太郎' } })
    expect(submit.disabled).toBe(true)
    expect(tableError.textContent).toBe('T1 はこの時間に別の予約があります')
    expect(within(footer).queryByRole('status')).toBeNull()
    expect(footer.textContent).not.toContain('この時間に別の予約があります')
    expect(within(dialog).getAllByText(/この時間に別の予約があります/)).toHaveLength(1)
  })

  it('人数が空なら押せる入力不足として扱い、0や999など範囲・形式外の値は未入力扱いせず形式エラーで押せなくする', async () => {
    render(
      <ReservationCreateDialog
        open
        accountId="account-1"
        storeId="store-1"
        staffRole="owner"
        tables={tables}
        preset={{ date: '2026-10-10', time: '18:00' }}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    )

    const dialog = await screen.findByRole('dialog', { name: '予約を入れる' })
    await waitFor(() => expect(fixture.reservationsDay).toHaveBeenCalled())
    const guestsInput = within(dialog).getByLabelText('人数') as HTMLInputElement
    const nameInput = within(dialog).getByLabelText('お名前') as HTMLInputElement
    const submit = within(dialog).getByRole('button', { name: '予約を入れる' }) as HTMLButtonElement
    fireEvent.change(nameInput, { target: { value: '山田 太郎' } })
    await waitFor(() => expect(submit.disabled).toBe(false))

    /* 0 や 999 は未入力（「人数を入れてください。」）にせず、形式・範囲の理由で押せない状態を保つ。 */
    for (const invalidValue of ['0', '999']) {
      fireEvent.change(guestsInput, { target: { value: invalidValue } })
      expect(submit.disabled).toBe(true)
      expect(dialog.textContent).toContain('1〜100名の整数で入れてください。')
      expect(dialog.textContent).not.toContain('人数を入れてください。')
      expect(dialog.textContent).not.toContain('この時間に人数が入る空いた卓がありません。')
      fireEvent.click(submit)
      expect(dialog.querySelector('[role="alert"][data-missing-input]')).toBeNull()
      expect(fixture.createReservation).not.toHaveBeenCalled()
    }

    /* 欄から離れた後は欄の下に形式エラーが出て、フッターに同じ文や空き卓なしを重ねない。 */
    fireEvent.blur(guestsInput)
    expect(document.getElementById('rc-guests-error')?.textContent).toBe('1〜100名の整数で入れてください。')
    expect(submit.disabled).toBe(true)
    expect(dialog.querySelector('[data-dialog-actions] [role="status"]')).toBeNull()

    /* 人数を空にした時は押せる不足になり、押すと「保存できません。人数を入れてください。」と赤枠・焦点が出る。 */
    fireEvent.change(guestsInput, { target: { value: '' } })
    expect(submit.disabled).toBe(false)
    nameInput.focus()
    fireEvent.click(submit)
    expect(fixture.createReservation).not.toHaveBeenCalled()
    expect(dialog.querySelector('[role="alert"][data-missing-input]')?.textContent).toBe('保存できません。人数を入れてください。')
    expect(document.getElementById('rc-guests-error')?.textContent).toBe('人数を入れてください。')
    await waitFor(() => expect(guestsInput.getAttribute('aria-invalid')).toBe('true'))
    await waitFor(() => expect(document.activeElement).toBe(guestsInput))
  })
})
