import { useEffect } from 'react'

const ONCE_MS = 1_000

/** ほかのタブやアプリから、この画面に戻って来た時に1回呼ぶ。戻る合図は2つ続けて来るので、1つにまとめる。 */
export function useReturnToPage(callback: () => void): void {
  useEffect(() => {
    let last = 0
    const back = () => {
      if (document.visibilityState !== 'visible' || Date.now() - last < ONCE_MS) return
      last = Date.now()
      callback()
    }
    document.addEventListener('visibilitychange', back)
    window.addEventListener('focus', back)
    return () => {
      document.removeEventListener('visibilitychange', back)
      window.removeEventListener('focus', back)
    }
  }, [callback])
}
