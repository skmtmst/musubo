import { useEffect, useState } from 'react'

/** 見えている間は毎分更新し、タブ復帰時に現在へ追いつく。再描画時も最新の時刻を返す。 */
export function useRelativeClock() {
  const [, setClock] = useState(() => Date.now())
  useEffect(() => {
    const refreshClock = () => { if (document.visibilityState === 'visible') setClock(Date.now()) }
    const timer = window.setInterval(refreshClock, 60_000)
    document.addEventListener('visibilitychange', refreshClock)
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', refreshClock) }
  }, [])
  return Date.now()
}
