'use client'

import { useEffect } from 'react'
import { inboxRoutingApi } from '@/lib/api/helpers/gap1'

/** 受信箱を操作した時だけ在席を更新する。不在の設定自体は変えず、5分以内の連続操作は間引く。 */
export function useInboxPresenceHeartbeat(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return
    let last = 0
    const touch = () => {
      if (document.visibilityState === 'hidden' || Date.now() - last < 5 * 60_000) return
      last = Date.now()
      void inboxRoutingApi.heartbeat().catch(() => {})
    }
    window.addEventListener('pointerdown', touch, { passive: true })
    window.addEventListener('keydown', touch)
    return () => {
      window.removeEventListener('pointerdown', touch)
      window.removeEventListener('keydown', touch)
    }
  }, [enabled])
}
