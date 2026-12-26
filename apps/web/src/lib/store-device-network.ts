import { isApiErrorInstance } from '@/components/shared/api-error-message'
import { NETWORK_FAILURE_MESSAGE } from '@/lib/api/transport/errors'

export const STORE_DEVICE_OFFLINE_WRITE_LOCK_REASON =
  '通信が切れているため、新しい予約や変更を止めています。通信が戻ってから操作してください。'

export const STORE_DEVICE_VERIFYING_WRITE_LOCK_REASON =
  '直前の操作が反映されたか確かめています。通信が戻って結果が分かるまでお待ちください。'

/**
 * サーバーから HTTP ステータス付き応答を受け取る前に通信が切れた失敗かどうかを判定する。
 * 400 / 401 / 403 / 404 / 409 / 422 / 500 などの確定応答は false を返す。
 */
export function isStoreDeviceNetworkError(error: unknown): boolean {
  if (!error) return false
  if (isApiErrorInstance(error)) {
    return error.status === 0
  }
  if (error && typeof error === 'object' && 'name' in error && error.name === 'AbortError') {
    return typeof navigator !== 'undefined' && navigator.onLine === false
  }
  if (error instanceof TypeError) {
    return true
  }
  if (error instanceof Error) {
    if (error.constructor?.name === 'QuietError') return false
    if (error.message === NETWORK_FAILURE_MESSAGE) return true
    if (
      /failed to fetch|networkerror|network request failed|load failed|通信できませんでした/i.test(
        error.message,
      )
    ) {
      return true
    }
    return typeof navigator !== 'undefined' && navigator.onLine === false
  }
  return false
}

export function formatStoreDeviceOfflineHeadline(
  lastSyncedHm: string | null,
  lastSyncedAtMs: number | null,
  nowMs: number = Date.now(),
): string {
  if (!lastSyncedHm) {
    return '通信が切れています — 最新の予約表を取得できていません'
  }
  const elapsedMinutes =
    lastSyncedAtMs !== null && Number.isFinite(lastSyncedAtMs)
      ? Math.max(0, Math.floor((nowMs - lastSyncedAtMs) / 60_000))
      : 0
  if (elapsedMinutes >= 1) {
    return `通信が切れています — ${lastSyncedHm} 時点の予約表を表示中（${elapsedMinutes}分前）`
  }
  return `通信が切れています — ${lastSyncedHm} 時点の予約表を表示中`
}
