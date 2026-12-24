'use client'

import { useEffect, useMemo, useState } from 'react'
import type { RestaurantClosure } from '@line-crm/shared'
import { notifyToast } from '@/components/shared/toast'
import { useStaffRole } from '@/lib/staff-role'
import { canEditFeature } from '@/lib/staff-capability'
import { restaurantGoogleApi } from '@/lib/restaurant-google-api'
import { restaurantTestApi, type RestaurantReservation, type RestaurantTable } from '@/lib/restaurant-test-api'
import ClosureDialog, { type ClosureDialogTarget } from './closure-dialog'
import { addDays, isGoogleUnconnected, rangeTitle } from './format'

type Loaded<T> = { state: 'loading' } | { state: 'error' } | { state: 'ready'; value: T }

const LOADING = { state: 'loading' } as const
const FAILED = { state: 'error' } as const

/**
 * ほかの画面から、休業日・貸切を足す窓だけを開く。窓は「休業日・貸切」タブと同じもの。
 * 窓が要る材料（重なる予約・予約サイト・Google の営業時間）は、開いた時にここで読む。
 * 店・日が変わったら呼ぶ側が key を変えて開き直す。
 */
export default function ClosureQuickAdd({ accountId, storeId, timezone, today, day, tables, onClose, onSaved }: {
  accountId: string
  storeId: string
  timezone: string
  today: string
  /** はじめの日に入れる日。過ぎた日なら今日にする。 */
  day: string
  tables: RestaurantTable[]
  onClose: () => void
  onSaved: (closure: RestaurantClosure) => void
}) {
  const canGoogle = canEditFeature('/restaurant-test/google', useStaffRole())
  const [target] = useState<ClosureDialogTarget>(() => ({ mode: 'add', day: day < today ? today : day }))
  const [reservations, setReservations] = useState<RestaurantReservation[]>([])
  const [media, setMedia] = useState<Loaded<Array<{ code: string; name: string }>>>(LOADING)
  const [google, setGoogle] = useState<Loaded<boolean>>(LOADING)

  useEffect(() => {
    let current = true
    const from = new Date(`${today}T00:00:00`).toISOString()
    const to = new Date(`${addDays(today, 92)}T00:00:00`).toISOString()
    /* 重なる予約の正しい一覧は窓が保存前に読む。ここの予約は電話番号を添えるためで、読めなくても続けられる。 */
    void restaurantTestApi.snapshot(accountId, { from, to, limit: 500, offset: 0 })
      .then((res) => { if (current) setReservations(res.data.reservations.filter((row) => row.store_id === storeId)) })
      .catch(() => undefined)
    void restaurantTestApi.mediaLinks(accountId, storeId)
      .then((res) => { if (current) setMedia({ state: 'ready', value: res.data.filter((item) => item.closeOnBooking).map(({ code, name }) => ({ code, name })) }) })
      .catch(() => { if (current) setMedia(FAILED) })
    void restaurantGoogleApi.profile(accountId)
      .then(() => { if (current) setGoogle({ state: 'ready', value: true }) })
      .catch((error) => { if (current) setGoogle(isGoogleUnconnected(error) ? { state: 'ready', value: false } : FAILED) })
    return () => { current = false }
  }, [accountId, storeId, today])

  const mediaList = useMemo(() => media.state === 'ready' ? media.value : [], [media])
  const googleStatus = google.state !== 'ready' ? google.state : google.value ? 'ready' : 'none'

  return (
    <ClosureDialog
      target={target}
      accountId={accountId}
      storeId={storeId}
      timezone={timezone}
      today={today}
      tables={tables}
      reservations={reservations}
      media={mediaList}
      mediaStatus={media.state}
      canGoogle={canGoogle && googleStatus !== 'none'}
      googleStatus={googleStatus}
      onClose={onClose}
      onSaved={(result) => {
        const kept = result.reservations > 0 ? `重なる予約 ${result.reservations} 件は取り消していません。1件ずつ連絡してください。` : ''
        const proposal = result.google === 'made'
          ? 'Google の営業時間の案も作りました。'
          : result.google === 'failed' ? 'Google の案は作れませんでした。「休業日・貸切」からもう一度作れます。' : ''
        notifyToast(`${rangeTitle(result.closure)}を閉じました。${kept}${proposal}`, result.google === 'failed' ? { tone: 'error' } : undefined)
        onSaved(result.closure)
      }}
    />
  )
}
