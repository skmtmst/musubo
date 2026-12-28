import { useEffect, useState } from 'react'
import { invalidateApiReads } from '@/lib/api/transport/read-cache'
import { loginApi, type LoginConnection } from './login-api'

const EVERY_MS = 4_000
/** 開いたまま置いた画面が、ずっと読み続けないようにする。戻って来れば、また見始める。 */
const LONGEST_MS = 15 * 60_000

/** 案内を開いている間、AI のアプリの方でつながるのを待つ。開く前からあった接続は数えない。 */
export function useNewConnection(accountId: string | null): LoginConnection | null {
  const [found, setFound] = useState<LoginConnection | null>(null)
  useEffect(() => {
    setFound(null)
    if (!accountId) return
    let known: Set<string> | null = null
    let busy = false
    let alive = true
    let since = Date.now()
    const look = async () => {
      if (busy || !alive || document.visibilityState !== 'visible' || Date.now() - since > LONGEST_MS) return
      busy = true
      try {
        invalidateApiReads('/api/ai-connect/connections')
        const active = (await loginApi.list(accountId)).data.filter((row) => row.status === 'active' && row.ready)
        if (!alive) return
        const before = known
        known ??= new Set(active.map((row) => row.id))
        const fresh = before && active.find((row) => !before.has(row.id))
        if (fresh) { alive = false; clearInterval(timer); setFound(fresh) }
      } catch { /* 次の番で、もう一度見る。 */ } finally { busy = false }
    }
    const back = () => { since = Date.now(); void look() }
    const timer = setInterval(() => void look(), EVERY_MS)
    window.addEventListener('focus', back)
    void look()
    return () => { alive = false; clearInterval(timer); window.removeEventListener('focus', back) }
  }, [accountId])
  return found
}
