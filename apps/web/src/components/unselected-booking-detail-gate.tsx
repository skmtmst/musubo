'use client'

/*
 * 店舗未選択のまま予約詳細（/booking/bookings/detail?id=...）を開いたときの所属店確認。
 * 予約の中身を返さない口（GET /api/booking/admin/bookings/:id/store）だけを読み、
 * 見られる店の予約だけ店名と切り替えボタンを出す。自動で店は切り替えない。
 * 見られない店の予約と存在しない予約は同じ「この予約は見つかりません」を出し、有無を漏らさない。
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import AccountRequiredState from '@/components/shared/account-required-state'
import Button from '@/components/shared/button'
import ListState from '@/components/shared/list-state'
import PagePending from '@/components/templates/page-pending'
import { ApiError } from '@/lib/api/transport/errors'

type BookingStoreState =
  | { status: 'loading' }
  | { status: 'ready'; lineAccountId: string; displayName: string }
  | { status: 'missing' }
  | { status: 'unavailable' }
  | { status: 'error'; error: unknown }

function classifyFailure(error: unknown): BookingStoreState {
  if (!(error instanceof ApiError) || error.status !== 404) return { status: 'error', error }
  return error.code === 'BOOKING_NOT_FOUND' ? { status: 'missing' } : { status: 'unavailable' }
}

function useBookingStore(bookingId: string): { state: BookingStoreState; reload: () => void } {
  const [result, setResult] = useState<{ bookingId: string; state: BookingStoreState } | null>(null)
  const requestRef = useRef(0)

  const load = useCallback(async () => {
    if (!bookingId) return
    const request = ++requestRef.current
    setResult({ bookingId, state: { status: 'loading' } })
    try {
      const { bookingApi } = await import('@/lib/api')
      const res = await bookingApi.getBookingStore(bookingId)
      if (request !== requestRef.current) return
      const data = res.success ? res.data : null
      setResult({
        bookingId,
        state:
          data && typeof data.lineAccountId === 'string' && data.lineAccountId
            ? {
                status: 'ready',
                lineAccountId: data.lineAccountId,
                displayName: typeof data.displayName === 'string' ? data.displayName : '',
              }
            : { status: 'error', error: null },
      })
    } catch (error) {
      if (request !== requestRef.current) return
      setResult({ bookingId, state: classifyFailure(error) })
    }
  }, [bookingId])

  useEffect(() => {
    void load()
    return () => {
      requestRef.current += 1
    }
  }, [load])

  const state: BookingStoreState = result && result.bookingId === bookingId ? result.state : { status: 'loading' }
  return { state, reload: () => { void load() } }
}

export default function UnselectedBookingDetailGate({
  bookingId,
  accounts,
  selectHref,
  fallback,
  onSelectAccount,
}: {
  bookingId: string
  accounts: ReadonlyArray<{ id: string; name: string; displayName?: string }>
  selectHref: string
  fallback: ReactNode
  onSelectAccount: (accountId: string) => void
}) {
  const { state, reload } = useBookingStore(bookingId)

  if (state.status === 'loading') {
    return <PagePending stage="store" />
  }

  // 段階配備中に画面が先に配られ Worker に口がまだ無い場合は、従来の未選択案内に戻す。
  if (state.status === 'unavailable') {
    return <>{fallback}</>
  }

  if (state.status === 'error') {
    return (
      <ListState
        kind="error"
        title="予約を確認できませんでした"
        description="通信状況を確認して、もう一度お試しください。"
        error={state.error ?? undefined}
        onRetry={reload}
      />
    )
  }

  const home = state.status === 'ready' ? accounts.find((account) => account.id === state.lineAccountId) : undefined
  if (!home) {
    return (
      <AccountRequiredState
        card={{
          title: 'この予約は見つかりません',
          description: 'URLを確認するか、LINE公式アカウントを選んで予約一覧から開いてください。',
          action: <Button href={selectHref} variant="primary">LINE公式アカウントを選択する</Button>,
        }}
      />
    )
  }

  const homeName = home.displayName || home.name
  return (
    <AccountRequiredState
      card={{
        title: `「${homeName}」の予約です`,
        description: 'この店に切り替えると、予約の詳細をそのまま開きます。',
        action: <Button variant="primary" onClick={() => onSelectAccount(home.id)}>この店に切り替えて開く</Button>,
      }}
    />
  )
}
