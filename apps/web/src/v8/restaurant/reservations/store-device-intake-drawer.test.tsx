// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { STORE_DEVICE_PERMISSION_KEY } from '@line-crm/shared'
import { forgetStaffIdentity, rememberStaffIdentity } from '@/lib/staff-identity-state'
import {
  clearStoreDeviceOperatorAndLock,
  setStoreDeviceOperator,
} from '@/lib/store-device-operator-state'
import {
  restaurantTestApi,
  type RestaurantReservation,
  type RestaurantTable,
} from '@/lib/restaurant-test-api'
import StoreDeviceIntakeDrawer from './store-device-intake-drawer'

const tableT1: RestaurantTable = {
  id: 'table-t1',
  store_id: 'store-shibuya',
  code: 'T1',
  label: '2人卓',
  seat_type: 'table',
  min_capacity: 1,
  max_capacity: 2,
  floor_x: 100,
  floor_y: 110,
  width: 64,
  height: 64,
  shape: 'rectangle',
  join_group: null,
  is_active: 1,
}

function makeReservation(overrides: Partial<RestaurantReservation> = {}): RestaurantReservation {
  return {
    id: 'res-occupied-1',
    store_id: 'store-shibuya',
    store_name: '見本 渋谷店',
    source: 'phone',
    external_id: null,
    customer_name: '見本 先客',
    customer_phone: '***-****-1111',
    line_uid: null,
    guest_count: 2,
    starts_at: '2026-10-01T09:00:00.000Z',
    ends_at: '2026-10-01T11:00:00.000Z',
    table_id: 'table-t1',
    table_label: 'T1',
    course_id: null,
    course_name: null,
    status: 'confirmed',
    allergy_note: null,
    allergies: [],
    note: null,
    staff_memo: null,
    cancel_reason: null,
    inbound_email_id: null,
    media_id: null,
    hold_expires_at: null,
    departed_at: null,
    arrived_at: null,
    created_at: '2026-10-01T01:00:00.000Z',
    updated_at: '2026-10-01T01:00:00.000Z',
    customer_version: 1,
    ...overrides,
  }
}

beforeEach(() => {
  window.localStorage.clear()
  window.sessionStorage.clear()
  clearStoreDeviceOperatorAndLock()
  forgetStaffIdentity()
  window.localStorage.setItem(
    'lh_staff_permissions',
    JSON.stringify(['/restaurant-test/reservations', STORE_DEVICE_PERMISSION_KEY]),
  )
  rememberStaffIdentity({
    id: 'staff-device-1',
    name: '渋谷店 iPad',
    role: 'staff',
    readOnly: false,
    permissionKeys: ['/restaurant-test/reservations', STORE_DEVICE_PERMISSION_KEY],
    permissionViewKeys: [],
  })
  setStoreDeviceOperator({ id: 'staff-takahashi', name: '高橋', storeId: 'store-shibuya' })
})

afterEach(() => {
  cleanup()
  clearStoreDeviceOperatorAndLock()
  forgetStaffIdentity()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('店舗端末の予約受付引き出し（受付種別の切替・LINE確認送信・満席時間帯の保護）', () => {
  it('電話予約で名前未入力の誤りを出したあとに「いま来店（飛び込み）」へ切り替えると、赤い誤り文と下の失敗の帯が消えて任意名のまま入店確定できる', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-10-01T08:00:00.000Z'))

    const createSpy = vi.spyOn(restaurantTestApi, 'createReservation')
    const walkInSpy = vi.spyOn(restaurantTestApi, 'walkIn').mockResolvedValue({
      success: true,
      data: makeReservation({ id: 'res-walkin-1', customer_name: 'ウォークイン' }),
    })
    const onCreated = vi.fn()

    render(
      <StoreDeviceIntakeDrawer
        open
        accountId="account-shibuya"
        storeId="store-shibuya"
        tables={[tableT1]}
        courses={[]}
        currentDayYmd="2026-10-01"
        currentDayReservations={[]}
        currentOpeningHours={[{ weekday: 4, periods: [{ opensAt: '18:00', closesAt: '23:00' }] }]}
        preset={{ date: '2026-10-01', time: '18:00' }}
        busy={false}
        onClose={vi.fn()}
        onCreated={onCreated}
      />,
    )

    // 電話予約のまま名前を空欄で確定すると、欄の赤エラーと引き出し下部の失敗帯の両方が出る
    fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }))
    expect(createSpy).not.toHaveBeenCalled()

    const nameInput = screen.getByLabelText(/お名前/)
    expect(nameInput.getAttribute('aria-invalid')).toBe('true')
    expect(screen.getByText('お名前を入力してください。')).toBeTruthy()
    expect(screen.getByText(/保存できません。お名前を入力してください。/)).toBeTruthy()
    expect(screen.getAllByRole('alert')).toHaveLength(2)

    // すでに選択中の「電話予約」をもう一度押しても表示中のエラーは勝手には消えない
    fireEvent.click(screen.getByRole('button', { name: '電話予約' }))
    expect(screen.getByText('お名前を入力してください。')).toBeTruthy()
    expect(screen.getByText(/保存できません。お名前を入力してください。/)).toBeTruthy()

    // 名前が任意の「いま来店（飛び込み）」へ切り替えると、欄の赤い誤り文も下の失敗の帯も即座に消える
    fireEvent.click(screen.getByRole('button', { name: /いま来店（飛び込み）/ }))
    expect(nameInput.getAttribute('aria-invalid')).not.toBe('true')
    expect(screen.queryByText('お名前を入力してください。')).toBeNull()
    expect(screen.queryByText(/保存できません。お名前を入力してください。/)).toBeNull()
    expect(screen.queryAllByRole('alert')).toHaveLength(0)

    // 名前未入力のまま飛び込み入店を確定すると「ウォークイン」として正常に登録される
    fireEvent.click(screen.getByRole('button', { name: '入店を確定する' }))
    await waitFor(() => expect(walkInSpy).toHaveBeenCalledTimes(1))
    expect(walkInSpy.mock.calls[0]![1]).toMatchObject({
      storeId: 'store-shibuya',
      tableId: 'table-t1',
      customerName: 'ウォークイン',
      guestCount: 2,
    })
    expect(onCreated).toHaveBeenCalledWith({})
  })

  it('友だちを選んで「LINEで確認を送る」をオンにしたあとに選択を解除すると、スイッチがオフに戻り送信データの notifyLine も false になる', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-10-01T08:00:00.000Z'))

    vi.spyOn(restaurantTestApi, 'customerSearch').mockResolvedValue({
      success: true,
      data: [
        {
          name: '見本 佐藤',
          phone: '090-****-4321',
          lineUid: 'U_SATO',
          friendAllergyState: 'none',
          friendAllergyValues: [],
          visitCount: 3,
        },
      ],
    })
    const createSpy = vi.spyOn(restaurantTestApi, 'createReservation').mockResolvedValue({
      success: true,
      data: {
        ...makeReservation({ id: 'res-created-1', customer_name: '見本 手入力' }),
        lineNotice: { sent: false },
      },
    })

    render(
      <StoreDeviceIntakeDrawer
        open
        accountId="account-shibuya"
        storeId="store-shibuya"
        tables={[tableT1]}
        courses={[]}
        currentDayYmd="2026-10-01"
        currentDayReservations={[]}
        currentOpeningHours={[{ weekday: 4, periods: [{ opensAt: '18:00', closesAt: '23:00' }] }]}
        preset={{ date: '2026-10-01', time: '18:00' }}
        busy={false}
        onClose={vi.fn()}
        onCreated={vi.fn()}
      />,
    )

    const lineSwitch = screen.getByRole('switch', { name: /LINEで確認を送る/ })
    expect(lineSwitch.getAttribute('aria-checked')).toBe('false')
    expect(lineSwitch.getAttribute('aria-disabled')).toBe('true')

    fireEvent.change(screen.getByLabelText(/電話番号でLINE友だちを探す/), {
      target: { value: '4321' },
    })
    const friendCard = await screen.findByRole('button', { name: /見本 佐藤 さま/ })

    // 友だちを選び、LINEで確認を送るスイッチをオンにする
    fireEvent.click(friendCard)
    expect(friendCard.getAttribute('aria-pressed')).toBe('true')
    expect(lineSwitch.getAttribute('aria-disabled')).not.toBe('true')
    fireEvent.click(lineSwitch)
    expect(lineSwitch.getAttribute('aria-checked')).toBe('true')

    // 友だちの選択を解除すると、スイッチが即座にオフへ戻る
    fireEvent.click(friendCard)
    expect(friendCard.getAttribute('aria-pressed')).toBe('false')
    expect(lineSwitch.getAttribute('aria-checked')).toBe('false')
    expect(lineSwitch.getAttribute('aria-disabled')).toBe('true')

    // 内部状態もオフに戻っているため、同じ友だちを選び直しても勝手にオンには戻らない
    fireEvent.click(friendCard)
    expect(friendCard.getAttribute('aria-pressed')).toBe('true')
    expect(lineSwitch.getAttribute('aria-checked')).toBe('false')

    // もう一度オンにしてから友だち選択を解除し、手入力の名前で予約を確定すると notifyLine: false で送られる
    fireEvent.click(lineSwitch)
    expect(lineSwitch.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(friendCard)
    expect(lineSwitch.getAttribute('aria-checked')).toBe('false')

    fireEvent.change(screen.getByLabelText(/お名前/), {
      target: { value: '見本 手入力' },
    })
    fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }))

    await waitFor(() => expect(createSpy).toHaveBeenCalledTimes(1))
    expect(createSpy.mock.calls[0]![1]).toMatchObject({
      customerName: '見本 手入力',
      lineUid: null,
      notifyLine: false,
    })
  })

  it('友だちを選んで「LINEで確認を送る」をオンにしたあとに電話番号欄を書き換えて選択が解除されたときも、スイッチがオフに戻り notifyLine: false で送られる', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-10-01T08:00:00.000Z'))

    vi.spyOn(restaurantTestApi, 'customerSearch').mockResolvedValue({
      success: true,
      data: [
        {
          name: '見本 佐藤',
          phone: '090-****-4321',
          lineUid: 'U_SATO',
          friendAllergyState: 'none',
          friendAllergyValues: [],
          visitCount: 3,
        },
      ],
    })
    const createSpy = vi.spyOn(restaurantTestApi, 'createReservation').mockResolvedValue({
      success: true,
      data: {
        ...makeReservation({ id: 'res-created-phone-edit', customer_name: '見本 別客' }),
        lineNotice: { sent: false },
      },
    })

    render(
      <StoreDeviceIntakeDrawer
        open
        accountId="account-shibuya"
        storeId="store-shibuya"
        tables={[tableT1]}
        courses={[]}
        currentDayYmd="2026-10-01"
        currentDayReservations={[]}
        currentOpeningHours={[{ weekday: 4, periods: [{ opensAt: '18:00', closesAt: '23:00' }] }]}
        preset={{ date: '2026-10-01', time: '18:00' }}
        busy={false}
        onClose={vi.fn()}
        onCreated={vi.fn()}
      />,
    )

    const phoneField = screen.getByLabelText(/電話番号でLINE友だちを探す/)
    const lineSwitch = screen.getByRole('switch', { name: /LINEで確認を送る/ })

    fireEvent.change(phoneField, { target: { value: '4321' } })
    const friendCard = await screen.findByRole('button', { name: /見本 佐藤 さま/ })
    fireEvent.click(friendCard)
    fireEvent.click(lineSwitch)
    expect(lineSwitch.getAttribute('aria-checked')).toBe('true')

    // 電話番号を書き換えて友だち選択が解除されるとスイッチがオフへ戻る
    fireEvent.change(phoneField, { target: { value: '090-0000-9999' } })
    expect(lineSwitch.getAttribute('aria-checked')).toBe('false')
    expect(lineSwitch.getAttribute('aria-disabled')).toBe('true')

    // 再び候補が出てもスイッチ状態はオフのまま
    const friendCardAgain = await screen.findByRole('button', { name: /見本 佐藤 さま/ })
    fireEvent.click(friendCardAgain)
    expect(lineSwitch.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(friendCardAgain)

    fireEvent.change(screen.getByLabelText(/お名前/), { target: { value: '見本 別客' } })
    fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }))

    await waitFor(() => expect(createSpy).toHaveBeenCalledTimes(1))
    expect(createSpy.mock.calls[0]![1]).toMatchObject({
      customerName: '見本 別客',
      lineUid: null,
      notifyLine: false,
    })
  })

  it('満席の時間帯は押しても選ばれず、選択中の空き時間帯のまま予約が送信される', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-10-01T08:00:00.000Z'))

    const createSpy = vi.spyOn(restaurantTestApi, 'createReservation').mockResolvedValue({
      success: true,
      data: makeReservation({
        id: 'res-created-2',
        customer_name: '見本 木村',
        starts_at: '2026-10-01T11:30:00.000Z',
        ends_at: '2026-10-01T13:30:00.000Z',
      }),
    })

    // T1(唯一の卓)が 18:00〜20:00 JST に予約済みのため、18:00〜19:30 の開始枠は満席、20:00 以降が空席になる
    const occupied = makeReservation({
      starts_at: '2026-10-01T09:00:00.000Z',
      ends_at: '2026-10-01T11:00:00.000Z',
      table_id: 'table-t1',
    })

    render(
      <StoreDeviceIntakeDrawer
        open
        accountId="account-shibuya"
        storeId="store-shibuya"
        tables={[tableT1]}
        courses={[]}
        currentDayYmd="2026-10-01"
        currentDayReservations={[occupied]}
        currentOpeningHours={[{ weekday: 4, periods: [{ opensAt: '18:00', closesAt: '23:00' }] }]}
        preset={{ date: '2026-10-01', time: '18:00' }}
        busy={false}
        onClose={vi.fn()}
        onCreated={vi.fn()}
      />,
    )

    const fullSlot1800 = screen.getByRole('button', { name: '18:00 満席' })
    const fullSlot1930 = screen.getByRole('button', { name: '19:30 満席' })
    const freeSlot2000 = screen.getByRole('button', { name: '20:00' })
    const freeSlot2030 = screen.getByRole('button', { name: '20:30' })

    expect(fullSlot1800.getAttribute('aria-disabled')).toBe('true')
    expect(fullSlot1800.getAttribute('aria-pressed')).toBe('false')
    expect(freeSlot2000.getAttribute('aria-pressed')).toBe('true')

    // 空いている 20:30 を選んだあとに満席の 18:00 や 19:30 を押しても選択は移らない
    fireEvent.click(freeSlot2030)
    expect(freeSlot2030.getAttribute('aria-pressed')).toBe('true')
    expect(freeSlot2000.getAttribute('aria-pressed')).toBe('false')

    fireEvent.click(fullSlot1800)
    fireEvent.click(fullSlot1930)
    expect(fullSlot1800.getAttribute('aria-pressed')).toBe('false')
    expect(fullSlot1930.getAttribute('aria-pressed')).toBe('false')
    expect(freeSlot2030.getAttribute('aria-pressed')).toBe('true')

    // 確定すると選択中の 20:30 JST (11:30Z) で送信され、満席の時刻にはならない
    fireEvent.change(screen.getByLabelText(/お名前/), {
      target: { value: '見本 木村' },
    })
    fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }))

    await waitFor(() => expect(createSpy).toHaveBeenCalledTimes(1))
    expect(createSpy.mock.calls[0]![1]).toMatchObject({
      customerName: '見本 木村',
      startsAt: new Date('2026-10-01T20:30:00+09:00').toISOString(),
      endsAt: new Date('2026-10-01T22:30:00+09:00').toISOString(),
    })
  })
})
