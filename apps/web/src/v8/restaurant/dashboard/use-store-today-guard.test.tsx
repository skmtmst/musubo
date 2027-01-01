// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({
  fetchApi: vi.fn(),
  snapshot: vi.fn(),
  storeContext: vi.fn(),
  rotation: vi.fn(),
  reservationsDay: vi.fn(),
  mediaLinks: vi.fn(),
  channelCloseTasks: vi.fn(),
  openingHours: vi.fn(),
  googleConnection: vi.fn(),
  listReviews: vi.fn(),
}))

// 本物と同じく、描画のたびに別の関数にしない（別にすると読み直しが止まらない）。
const table = vi.hoisted(() => ({ begin: () => 1, accept: () => undefined, tableDefinition: undefined }))

vi.mock('@/lib/api', () => ({ fetchApi: fx.fetchApi }))
vi.mock('@/lib/restaurant-test-api', () => ({
  restaurantTestApi: {
    snapshot: fx.snapshot,
    storeContext: fx.storeContext,
    rotation: fx.rotation,
    reservationsDay: fx.reservationsDay,
    mediaLinks: fx.mediaLinks,
    channelCloseTasks: fx.channelCloseTasks,
    openingHours: fx.openingHours,
  },
}))
vi.mock('@/lib/restaurant-google-api', () => ({
  restaurantGoogleApi: {
    connection: fx.googleConnection,
    listReviews: fx.listReviews,
  },
}))
vi.mock('../booking-kit/use-table-definition', () => ({
  useTableDefinition: () => table,
}))

import type { StaffMember } from '@line-crm/shared'
import { ApiError } from '@/lib/api/transport/errors'
import { forgetStaffIdentity, rememberStaffIdentity } from '@/lib/staff-identity-state'
import { loadStoreMedia, useStoreToday } from './use-store-today'

function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

describe('useStoreToday アカウント切替時の旧店舗データ破棄と媒体応答検証', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    fx.fetchApi.mockResolvedValue({ success: true, data: [{ code: 'tabelog', name: '食べログ', receiveMethod: 'email' }] })
    fx.mediaLinks.mockResolvedValue({ success: true, data: [{ code: 'tabelog', name: '食べログ', pageUrl: 'https://example.com', loginUrl: null }] })
    fx.snapshot.mockResolvedValue({
      data: {
        stores: [{ id: 'store-a', line_account_id: 'acc-a', status: 'active', name: 'A店' }],
      },
    })
    fx.storeContext.mockResolvedValue({ data: { selectedStore: { id: 'store-a' } } })
    fx.rotation.mockResolvedValue({ data: { total: 1 } })
    fx.reservationsDay.mockResolvedValue({ data: { reservations: [{ id: 'res-a', guest_name: 'A顧客' }] } })
    fx.channelCloseTasks.mockResolvedValue({ data: [{ id: 'task-a' }] })
    fx.openingHours.mockResolvedValue({ data: { hours: [{ day: 'mon', open: '11:00', close: '22:00' }] } })
    fx.googleConnection.mockResolvedValue({
      connection: { status: 'connected' },
      summary: { unrepliedCount: 1 },
    })
    fx.listReviews.mockResolvedValue({ reviews: [{ id: 'rev-a', comment: 'A店の口コミ' }] })
  })

  afterEach(() => {
    cleanup()
  })

  it('アカウント切替・選択解除時に前店舗の予約・媒体・営業時間・Google口コミを残さない', async () => {
    const { result, rerender } = renderHook(
      ({ accountId }: { accountId: string | null }) => useStoreToday(accountId),
      { initialProps: { accountId: 'acc-a' as string | null } },
    )

    await waitFor(() => {
      expect(result.current.today).toHaveLength(1)
      expect(result.current.media).toHaveLength(1)
      expect(result.current.hours).toHaveLength(1)
      expect(result.current.latestReview?.id).toBe('rev-a')
    })

    const pendingSnap = deferred<unknown>()
    const pendingGoogle = deferred<unknown>()
    fx.snapshot.mockReturnValueOnce(pendingSnap.promise)
    fx.googleConnection.mockReturnValueOnce(pendingGoogle.promise)

    rerender({ accountId: 'acc-b' })
    expect(result.current.today).toBeNull()
    expect(result.current.media).toBeNull()
    expect(result.current.closeTasks).toBeNull()
    expect(result.current.hours).toBeNull()
    expect(result.current.google).toBeNull()
    expect(result.current.latestReview).toBeNull()
    expect(result.current.oldestReview).toBeNull()

    rerender({ accountId: null })
    expect(result.current.today).toBeNull()
    expect(result.current.snapshot).toBeNull()
    expect(result.current.google).toBeNull()

    await act(async () => {
      pendingSnap.resolve({ data: { stores: [] } })
      pendingGoogle.resolve({ connection: { status: 'disconnected' }, summary: { unrepliedCount: 0 } })
    })
  })

  it('loadStoreMedia は配列でない不正な媒体応答で TypeError ではなく明示的なエラーを返す', async () => {
    fx.fetchApi.mockResolvedValueOnce({ success: true, data: null })
    await expect(loadStoreMedia('acc-a', 'store-a')).rejects.toThrow('invalid_channels_response')

    fx.fetchApi.mockResolvedValueOnce({ success: true, data: [] })
    fx.mediaLinks.mockResolvedValueOnce({ success: true, data: 'broken' })
    await expect(loadStoreMedia('acc-a', 'store-a')).rejects.toThrow('invalid_media_links_response')
  })

  it('今日の予約は、媒体の読み取りが失敗しても、どの店の何日の物かを添えて渡す', async () => {
    fx.mediaLinks.mockRejectedValue(new Error('media'))
    const { result } = renderHook(() => useStoreToday('acc-a'))
    await waitFor(() => expect(result.current.error).toBeTruthy())
    expect(result.current.today).toBeNull()
    expect(result.current.dayReservations).toMatchObject({ accountId: 'acc-a', storeId: 'store-a', previous: false, rows: [{ id: 'res-a' }] })
    expect(result.current.dayReservations?.day).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(result.current.dayReservationsFailed).toBe(false)
  })

  it('読み直しの失敗では前の内容を最新でない印つきで残し、権限が無くなった時は消す', async () => {
    const { result } = renderHook(() => useStoreToday('acc-a'))
    await waitFor(() => expect(result.current.dayReservations?.rows).toHaveLength(1))
    fx.reservationsDay.mockRejectedValue(new Error('network'))
    await act(async () => { await result.current.reload() })
    expect(result.current.dayReservationsFailed).toBe(true)
    expect(result.current.dayReservations?.rows).toHaveLength(1)
    fx.reservationsDay.mockRejectedValue(new ApiError(403, '権限がありません'))
    await act(async () => { await result.current.reload() })
    expect(result.current.dayReservationsFailed).toBe(true)
    expect(result.current.dayReservations).toBeNull()
  })
  it('控えのお名前を、同じ本人・同じ権限の時だけ「前回の物」の印つきで先に出す', async () => {
    const person = (id: string, permissionKeys: string[]) => ({ id, role: 'staff', permissionKeys }) as unknown as StaffMember
    rememberStaffIdentity(person('staff-1', ['a']))
    const first = renderHook(() => useStoreToday('acc-a'))
    await waitFor(() => expect(first.result.current.updatedAt).toBeTruthy())
    first.unmount()
    fx.snapshot.mockReturnValue(new Promise(() => {}))

    const again = renderHook(() => useStoreToday('acc-a'))
    await waitFor(() => expect(again.result.current.dayReservations).toMatchObject({ previous: true, rows: [{ id: 'res-a' }] }))
    again.unmount()
    for (const next of [person('staff-2', ['a']), person('staff-1', [])]) {
      rememberStaffIdentity(next)
      const other = renderHook(() => useStoreToday('acc-a'))
      await act(async () => {})
      expect(other.result.current.dayReservations).toBeNull()
      expect(other.result.current.today).toBeNull()
      other.unmount()
    }
    forgetStaffIdentity()
  })

  describe('前回の表示を出してよい境目', () => {
    const who = (id: string) => rememberStaffIdentity({ id, role: 'owner', permissionKeys: [] } as unknown as StaffMember)
    const empty = (today: ReturnType<typeof useStoreToday>) => {
      expect(today.dayReservations).toBeNull()
      expect(today.today).toBeNull()
      expect(today.store).toBeNull()
      expect(today.closeTasks).toBeNull()
      expect(today.showingPrevious).toBe(false)
    }
    /** 一度読み終えて控えを残してから閉じる。 */
    async function openedBefore(id: string) {
      who(id)
      const first = renderHook(() => useStoreToday('acc-a'))
      await waitFor(() => expect(first.result.current.updatedAt).toBeTruthy())
      first.unmount()
    }
    afterEach(() => { forgetStaffIdentity(); localStorage.clear() })

    it('選んでいる店を確かめ終わるまで出さず、別の店に変わっていたら一度も出さない', async () => {
      await openedBefore('store-check')
      fx.snapshot.mockReturnValue(new Promise(() => {}))
      for (const [selected, shown] of [['store-b', false], ['store-a', true]] as const) {
        const context = deferred<unknown>()
        fx.storeContext.mockReturnValue(context.promise)
        const view = renderHook(() => useStoreToday('acc-a'))
        await act(async () => {})
        empty(view.result.current)
        await act(async () => context.resolve({ data: { selectedStore: { id: selected } } }))
        if (shown) expect(view.result.current.dayReservations).toMatchObject({ storeId: 'store-a', previous: true })
        else empty(view.result.current)
        view.unmount()
      }
    })

    it('店を確かめられない時・選んでいる店が無い時は出さない', async () => {
      await openedBefore('store-unknown')
      fx.snapshot.mockReturnValue(new Promise(() => {}))
      fx.storeContext.mockResolvedValue({ data: { selectedStore: null } })
      const none = renderHook(() => useStoreToday('acc-a'))
      await act(async () => {})
      empty(none.result.current)
      none.unmount()
      fx.storeContext.mockRejectedValue(new Error('offline'))
      const offline = renderHook(() => useStoreToday('acc-a'))
      await act(async () => {})
      empty(offline.result.current)
    })

    it('控えに、アレルギーの品目・電話番号・要望・店内メモ・担当者の連絡先を残さない', async () => {
      fx.snapshot.mockResolvedValue({ data: {
        stores: [{ id: 'store-a', line_account_id: 'acc-a', status: 'active', name: 'A店', reservation_token: 'token-x' }, { id: 'store-b', line_account_id: 'acc-b', status: 'active', name: 'B店' }],
        tables: [{ id: 't1', store_id: 'store-a', code: 'T1' }], menuItems: [{ id: 'm1', store_id: 'store-a', name: 'コースA', allergens_json: '["かに"]' }],
        memberships: [{ id: 'p1', store_id: 'store-a', email: 'person@example.invalid' }],
      } })
      fx.reservationsDay.mockResolvedValue({ data: { reservations: [{ id: 'res-a', store_id: 'store-a', customer_name: 'A顧客', allergy_note: 'えび', allergies: [{ kind: 'option', value: 'そば' }], allergyState: 'present', friend_allergy: '落花生', course_allergens_json: '["卵"]', allergenOverlap: ['小麦'], dining_snapshot_json: '{"allergy":"乳"}', customer_phone: '09000000000', note: '要望の文', staff_memo: '店内の文' }] } })
      await openedBefore('slim-store')
      const raw = Object.entries(localStorage).filter(([key]) => key.includes('store-today:')).map(([, value]) => String(value)).join('')
      for (const kept of ['A顧客', 'T1', 'コースA']) expect(raw).toContain(kept)
      for (const secret of ['えび', 'そば', 'present', '落花生', '卵', '小麦', '乳', 'かに', '09000000000', '要望の文', '店内の文', 'person@example.invalid', 'token-x', 'B店']) expect(raw).not.toContain(secret)
    })

    it('店の確かめ直しに失敗した間も読めていた今日の予約を最新でない印つきで残し、別の店・権限なしでは消す', async () => {
      who('keep-day')
      const view = renderHook(() => useStoreToday('acc-a'))
      await waitFor(() => expect(view.result.current.dayReservations?.rows).toHaveLength(1))
      const again = async () => { await act(async () => { await view.result.current.reload() }) }
      const kept = { dayReservationsFailed: true, dayReservations: { storeId: 'store-a', previous: false, rows: [{ id: 'res-a' }] } }
      fx.storeContext.mockRejectedValueOnce(new Error('offline'))
      await again()
      expect(view.result.current.store).toBeNull()
      expect(view.result.current).toMatchObject(kept)
      // 店を確かめ直せて、予約を読み終わるまでの間も消さない。
      const day = deferred<unknown>()
      fx.reservationsDay.mockReturnValue(day.promise)
      await again()
      expect(view.result.current.store?.id).toBe('store-a')
      expect(view.result.current).toMatchObject(kept)
      await act(async () => day.resolve({ data: { reservations: [{ id: 'res-new' }] } }))
      expect(view.result.current).toMatchObject({ dayReservationsFailed: false, dayReservations: { rows: [{ id: 'res-new' }] } })
      fx.reservationsDay.mockReturnValue(new Promise(() => {}))
      fx.snapshot.mockResolvedValueOnce({ data: { stores: [{ id: 'store-b', line_account_id: 'acc-a', status: 'active', name: 'B店' }] } })
      fx.storeContext.mockResolvedValueOnce({ data: { selectedStore: { id: 'store-b' } } })
      await again()
      expect(view.result.current.store?.id).toBe('store-b')
      expect(view.result.current.dayReservations).toBeNull()
      expect(view.result.current.dayReservationsFailed).toBe(false)
      view.unmount()

      fx.reservationsDay.mockResolvedValue({ data: { reservations: [{ id: 'res-a' }] } })
      const denied = renderHook(() => useStoreToday('acc-a'))
      await waitFor(() => expect(denied.result.current.dayReservations?.rows).toHaveLength(1))
      fx.snapshot.mockRejectedValue(new ApiError(403, '権限がありません'))
      await act(async () => { await denied.result.current.reload() })
      expect(denied.result.current.dayReservations).toBeNull()
    })

    it('最新を読めた後に店の確認からやり直しても、入場時の古い控えへ戻さない', async () => {
      await openedBefore('no-rollback')
      fx.reservationsDay.mockResolvedValue({ data: { reservations: [{ id: 'res-new' }] } })
      const view = renderHook(() => useStoreToday('acc-a'))
      await waitFor(() => expect(view.result.current.today).toMatchObject([{ id: 'res-new' }]))
      fx.snapshot.mockRejectedValueOnce(new Error('offline'))
      await act(async () => { await view.result.current.reload() })
      fx.snapshot.mockReturnValue(new Promise(() => {}))
      await act(async () => { void view.result.current.reload() })
      expect(view.result.current.showingPrevious).toBe(true)
      expect(view.result.current.today).toMatchObject([{ id: 'res-new' }])
    })

    it.each(['reservationsDay', 'channelCloseTasks', 'mediaLinks', 'snapshot', 'storeContext'] as const)('%s が 403 なら控えを隠して捨て、次に開いても出さない', async (name) => {
      await openedBefore(`denied-${name}`)
      fx[name].mockRejectedValue(new ApiError(403, '権限がありません'))
      const view = renderHook(() => useStoreToday('acc-a'))
      await waitFor(() => expect(view.result.current.error).toBeTruthy())
      expect(view.result.current.showingPrevious).toBe(false)
      expect(view.result.current.today).toBeNull()
      expect(view.result.current.closeTasks).toBeNull()
      expect(view.result.current.dayReservations?.previous ?? false).toBe(false)
      expect(Object.keys(localStorage).filter((key) => key.includes('store-today:'))).toEqual([])
      view.unmount()
      fx[name].mockReturnValue(new Promise(() => {}))
      const again = renderHook(() => useStoreToday('acc-a'))
      await act(async () => {})
      expect(again.result.current.showingPrevious).toBe(false)
    })

    it('開いたまま予約の権限が無くなったら、読めていた予約も消す。通信の失敗では消さない', async () => {
      who('open-denied')
      const view = renderHook(() => useStoreToday('acc-a'))
      await waitFor(() => expect(view.result.current.today).toHaveLength(1))
      fx.reservationsDay.mockRejectedValue(new Error('offline'))
      await act(async () => { await view.result.current.reload() })
      expect(view.result.current.today).toHaveLength(1)
      fx.reservationsDay.mockRejectedValue(new ApiError(403, '権限がありません'))
      await act(async () => { await view.result.current.reload() })
      expect(view.result.current.today).toBeNull()
      expect(view.result.current.dayReservations).toBeNull()
    })
  })
})
