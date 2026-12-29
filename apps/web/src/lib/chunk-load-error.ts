import { requestUnsavedAction } from './unsaved-action'

/** 配備後に部品のファイルが見つからない種類の読み込み失敗かどうかを判定する。 */
export function isChunkLoadError(error: unknown): boolean {
  const seen = new Set<unknown>()
  let current: unknown = error
  while (typeof current === 'object' && current !== null && !seen.has(current)) {
    seen.add(current)
    const candidate = current as { cause?: unknown; name?: unknown }
    if (candidate.name === 'ChunkLoadError') return true
    current = candidate.cause
  }
  return false
}

/** 通信が切れている間は画面ごと開き直すとブラウザの切断画面になるため、その場の取り直しに回す。 */
export function shouldReloadForChunkLoadError(error: unknown): boolean {
  if (!isChunkLoadError(error)) return false
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false
  return true
}

/** 未保存の入力がある画面では離脱確認を通してから、画面全体を読み込み直す。通信切断中はその場の取り直しへ戻す。 */
export function reloadForChunkLoadError(onOfflineFallback?: () => void): void {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    onOfflineFallback?.()
    return
  }
  requestUnsavedAction(() => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      onOfflineFallback?.()
      return
    }
    window.location.reload()
  })
}
