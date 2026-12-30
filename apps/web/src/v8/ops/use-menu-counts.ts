import { useEffect, useState } from 'react'
import { api } from '@/lib/api'

export interface OpsMenuCounts { applications: number; support: number }

/** 状態を変えた画面が知らせると、札をすぐ数え直す。 */
export const OPS_COUNTS_CHANGED = 'ops-menu-counts-changed'

/** 左のメニューの札。開いた時・画面を移った時・戻って来た時と、1分ごとに読み直す。読めない時は前の数のまま。 */
export function useOpsMenuCounts(enabled: boolean, pathname: string): OpsMenuCounts | null {
  const [counts, setCounts] = useState<OpsMenuCounts | null>(null)
  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    let turn = 0
    const load = async () => {
      if (document.visibilityState === 'hidden') return
      const mine = ++turn
      try {
        const res = await api.ops.menuCounts()
        if (!cancelled && mine === turn && res.success) setCounts(res.data)
      } catch { /* 札が読めなくても、画面は止めない */ }
    }
    void load()
    const timer = setInterval(() => void load(), 60_000)
    const reload = () => { void load() }
    document.addEventListener('visibilitychange', reload)
    window.addEventListener(OPS_COUNTS_CHANGED, reload)
    return () => {
      cancelled = true
      clearInterval(timer)
      document.removeEventListener('visibilitychange', reload)
      window.removeEventListener(OPS_COUNTS_CHANGED, reload)
    }
  }, [enabled, pathname])
  return counts
}
