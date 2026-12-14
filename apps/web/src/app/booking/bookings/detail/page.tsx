'use client'
import type { BookingDetailModel } from './use-booking-detail'
import { useBookingDetail } from './use-booking-detail'
export type { BookingDetailModel } from './use-booking-detail'

import BookingDetailScreen from './detail-screen'
import { UnsavedLeaveDialog } from '@/lib/unsaved-leave-dialog'

import { Suspense } from 'react'
import PageLoadFrame from '@/components/templates/page-load-frame'
import ListState from '@/components/shared/list-state'

function BookingDetailController() {
  const model = useBookingDetail()
  return <>
    <BookingDetailScreen model={model} />
    <UnsavedLeaveDialog open={model.leaveTarget !== null} subject="予約の変更" onConfirm={model.confirmLeave} onCancel={model.cancelLeave} />
  </>
}

export default function BookingDetailPage() {
  return <Suspense fallback={<PageLoadFrame title="予約の詳細"><ListState kind="loading" title="予約を読み込んでいます" /></PageLoadFrame>}><BookingDetailController /></Suspense>
}
