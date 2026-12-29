'use client'

import { useEffect, useState } from 'react'
import * as adminVersionCache from './admin-version-cache'
import { loadAdminVersionDetail, type AdminVersionDetail } from './admin-version-cache'

function peekCachedVersion(): AdminVersionDetail | null {
  let peek: (() => AdminVersionDetail | null) | undefined
  try { peek = adminVersionCache.peekAdminVersionDetail } catch { peek = undefined }
  const value = typeof peek === 'function' ? peek() : null
  return value?.version ? value : null
}

/** サイドバーと同じ稼働版の観測値。配備履歴や公開済みの最新版では穴埋めしない。 */
export function useRunningVersion() {
  const [state, setState] = useState<{ detail: AdminVersionDetail | null; loading: boolean }>(() => {
    const cached = peekCachedVersion()
    return { detail: cached, loading: cached === null }
  })
  useEffect(() => {
    let active = true
    void loadAdminVersionDetail().then(
      value => { if (active) setState({ detail: value.version ? value : null, loading: false }) },
      () => { if (active) setState({ detail: null, loading: false }) },
    )
    return () => { active = false }
  }, [])
  return { detail: state.detail, loading: state.loading, statusText: state.loading ? '確認中' : state.detail ? '稼働版を確認' : '確認できませんでした' }
}
