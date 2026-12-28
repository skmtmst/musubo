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

/** 未保存の入力がある画面では離脱確認を通してから、画面全体を読み込み直す。 */
export function reloadForChunkLoadError(): void {
  requestUnsavedAction(() => {
    window.location.reload()
  })
}
