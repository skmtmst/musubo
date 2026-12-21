import { fetchApi } from '@/lib/api'

/** はじめにやること「予約の流れを試す」（飲食店）の進み具合。 */
export type BookingTrialState = {
  accountName: string | null
  friendUrl: string | null
  verificationPending: boolean
  steps: { friend: boolean; booking: boolean; notice: boolean; ledger: boolean }
  reservation: { id: string; startsAt: string; guestCount: number } | null
  /** 予約は入ったのに、完了メッセージをまだ送れていない。 */
  noticeStalled: boolean
  completed: boolean
}

function request<T>(accountId: string, action?: 'identity' | 'complete', body?: unknown): Promise<T> {
  const path = '/api/getting-started/booking-trial' + (action ? '/' + action : '')
  return fetchApi<{ success: true; data: T }>(path + '?' + new URLSearchParams({ account_id: accountId }), {
    accountId,
    method: action ? 'POST' : 'GET',
    cache: 'no-store',
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }).then(result => result.data)
}

export const bookingTrialApi = {
  status: (accountId: string) => request<BookingTrialState>(accountId),
  identity: (accountId: string) => request<{ verificationUrl: string | null }>(accountId, 'identity'),
  complete: (accountId: string, outcome: 'cancel' | 'keep') => request<BookingTrialState>(accountId, 'complete', { outcome }),
}
