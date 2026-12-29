import { useCallback, useEffect, useState } from 'react'
import { ApiError } from '@/lib/api'
import { invalidateApiReads } from '@/lib/api/transport/read-cache'
import { useReturnToPage } from '@/lib/use-return-to-page'
import { loginApi, type LoginConnection } from './login-api'

const EVERY_MS = 4_000
const SLOWEST_MS = 60_000
const MOST_FAILURES = 5
/** 開いたまま置いた画面が、ずっと読み続けないようにする。戻って来れば、また見始める。 */
const LONGEST_MS = 15 * 60_000

export interface NewConnection {
  found: LoginConnection | null
  /** 自動で確かめるのをやめた。戻って来るか、開き直すとまた始まる。 */
  stopped: boolean
}
const WAITING: NewConnection = { found: null, stopped: false }

/**
 * 案内を開いている間、AI のアプリの方でつながるのを待つ。開く前からあった接続は数えない。
 * 読めない時は間を延ばし、続けて読めない時と権限が無い時はやめる。
 */
export function useNewConnection(accountId: string | null): NewConnection {
  const [state, setState] = useState<NewConnection>(WAITING)
  const [round, setRound] = useState(0)
  const [known, setKnown] = useState<{ accountId: string; ids: Set<string> } | null>(null)
  useEffect(() => { setKnown(null); setState(WAITING) }, [accountId])
  useReturnToPage(useCallback(() => setRound((value) => value + 1), []))
  const before = known?.accountId === accountId ? known.ids : null
  useEffect(() => {
    if (!accountId) return
    let alive = true
    let timer: ReturnType<typeof setTimeout> | undefined
    let failures = 0
    let ids = before
    const since = Date.now()
    setState((current) => current.found ? current : WAITING)
    const give = () => setState((current) => current.found ? current : { found: null, stopped: true })
    const look = async () => {
      if (!alive || document.visibilityState !== 'visible') return
      if (Date.now() - since > LONGEST_MS) { give(); return }
      try {
        invalidateApiReads('/api/ai-connect/connections')
        const active = (await loginApi.list(accountId)).data.filter((row) => row.status === 'active' && row.ready)
        if (!alive) return
        failures = 0
        const fresh = ids && active.find((row) => !ids?.has(row.id))
        if (fresh) { setState({ found: fresh, stopped: false }); return }
        if (!ids) { ids = new Set(active.map((row) => row.id)); setKnown({ accountId, ids }) }
      } catch (error) {
        if (!alive) return
        failures += 1
        if (failures >= MOST_FAILURES || (error instanceof ApiError && (error.status === 401 || error.status === 403))) { give(); return }
      }
      timer = setTimeout(() => void look(), Math.min(SLOWEST_MS, EVERY_MS * 2 ** failures))
    }
    void look()
    return () => { alive = false; clearTimeout(timer) }
    // 覚えた一覧は、見始めた時の物だけを使う。覚えるたびに始め直さない。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountId, round])
  return state
}
