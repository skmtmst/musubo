'use client'

import { usePathname } from 'next/navigation'
import { useEffect, useState } from 'react'
import { api } from '@/lib/api'
import { manualScreenKeyForPath } from '@/lib/manual-screen-key'

/**
 * 画面のマニュアルURLを正本表（/settings/manual-links）から引く。
 *
 * 未登録・開けない・画面IDが無いときは null を返す。受け側はリンク自体を
 * 出さないこと（「押したら無い」を作らない、トップバーと同じ決まり）。
 * 監査 R128: 画面内の「マニュアル」ボタンもこの正本表を引き、
 * /support（メールの受信箱）へ固定で飛ばさない。
 */
export function useManualHref(pathname?: string): string | null {
  const current = usePathname()
  const path = pathname ?? current
  const screen = path ? manualScreenKeyForPath(path) : null
  const [resolved, setResolved] = useState<{ screen: string; url: string | null } | null>(null)
  useEffect(() => {
    if (!screen) {
      setResolved(null)
      return
    }
    let live = true
    api.manualLinks.lookup(screen)
      .then((res) => {
        if (!live) return
        const raw = res.success && typeof res.data?.url === 'string' ? res.data.url.trim() : ''
        setResolved({ screen, url: raw || null })
      })
      .catch(() => {
        if (live) setResolved({ screen, url: null })
      })
    return () => { live = false }
  }, [screen])
  return screen && resolved?.screen === screen ? resolved.url : null
}

/**
 * 手順（task）のガイドURLを正本表から引く（API 組2：keyKind=task）。
 * 未設定・未確認・開けないときは null。受け側はボタンを出さない。
 */
export function useTaskManualHref(key: string): string | null {
  const [resolved, setResolved] = useState<{ key: string; url: string | null } | null>(null)
  useEffect(() => {
    if (!key) {
      setResolved(null)
      return
    }
    let live = true
    api.manualLinks.lookup(key, 'task')
      .then((res) => {
        if (!live) return
        const raw = res.success && typeof res.data?.url === 'string' ? res.data.url.trim() : ''
        setResolved({ key, url: raw || null })
      })
      .catch(() => {
        if (live) setResolved({ key, url: null })
      })
    return () => { live = false }
  }, [key])
  return key && resolved?.key === key ? resolved.url : null
}
