'use client'

import { useEffect } from 'react'
import { reloadForChunkLoadError, shouldReloadForChunkLoadError } from '@/lib/chunk-load-error'
import { reportClientRuntimeError } from '@/lib/client-error-reporting'

const RELOADED_KEY = 'lh_chunk_reloaded_at'

/** 10分以内に開き直していれば、くり返さずに画面を出す。 */
function reloadOnce(): boolean {
  try {
    if (Date.now() - Number(sessionStorage.getItem(RELOADED_KEY) ?? 0) < 10 * 60_000) return false
    sessionStorage.setItem(RELOADED_KEY, String(Date.now()))
  } catch { return false }
  window.location.reload()
  return true
}

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  useEffect(() => {
    // 配備の直後は、開いたままの画面が前の版の部品を探して失敗する。1回だけ自動で開き直す。
    if (error.name === 'ChunkLoadError' && reloadOnce()) return
    void reportClientRuntimeError(error, 'next.global-error').catch(() => undefined)
  }, [error])

  // 画面の部品を読めなかった時は、作り直しても同じ部品を使うので、画面ごと開き直す。
  const retry = () => {
    if (shouldReloadForChunkLoadError(error)) reloadForChunkLoadError(reset)
    else reset()
  }

  return (
    <html lang="ja">
      <head>
        <title>画面を表示できませんでした</title>
      </head>
      <body style={{ margin: 0, fontFamily: 'system-ui, sans-serif', background: '#f6f7f6' }}>
        <main style={{ maxWidth: 560, margin: '12vh auto', padding: 32, background: '#fff', borderRadius: 16 }}>
          <h1 style={{ fontSize: 22 }}>画面を表示できませんでした</h1>
          <p style={{ fontSize: 13, lineHeight: 1.7, color: '#555' }}>
            エラーは自動的に担当者へ報告されました。再読み込みしても直らない場合は、表示された時刻をお知らせください。
          </p>
          <button type="button" onClick={retry} style={{ padding: '10px 18px', borderRadius: 8, border: 0, cursor: 'pointer' }}>
            もう一度試す
          </button>
        </main>
      </body>
    </html>
  )
}
