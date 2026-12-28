import { useEffect } from 'react'

/** ほかのタブやアプリから、この画面に戻って来た時に1回呼ぶ。 */
export function useReturnToPage(callback: () => void): void {
  useEffect(() => {
    const back = () => { if (document.visibilityState === 'visible') callback() }
    document.addEventListener('visibilitychange', back)
    window.addEventListener('focus', back)
    return () => {
      document.removeEventListener('visibilitychange', back)
      window.removeEventListener('focus', back)
    }
  }, [callback])
}
