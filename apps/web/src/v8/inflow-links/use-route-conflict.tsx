'use client'

import { useEffect, useRef, useState, type RefObject } from 'react'
import type { EntryRoute } from '@line-crm/shared'
import { api } from '@/lib/api'
import Notice, { NoticeStack } from '@/components/shared/notice'
import { SaveConflictBand, isConflictResponse } from '@/components/shared/save-conflict'

/** 開いた後にほかの人が保存していた、という断りか。同じ 409 でも、末尾や送り先の断りとは分ける。 */
export const isRouteVersionConflict = (cause: unknown) => isConflictResponse(cause) && cause.code === 'VERSION_CONFLICT'

/** 案内が出ている間、押せない操作に添える理由。 */
export const ROUTE_CONFLICT_REASON = '最新を読み込んでから、もう一度お試しください。'

/**
 * 受付・転送のように1回で済む操作が、ほかの人の変更とぶつかった時の案内と読み直し。
 * 下書きが無いので「違いを比べる」は出さず、最新の内容を見てから、もう一度押してもらう。
 */
export function useRouteConflict(routeId: string, onLatest: (route: EntryRoute) => void): {
  /** この画面・窓がまだ出ているか。離れた後に届いた応答で知らせを出さないために見る。 */
  active: RefObject<boolean>
  conflicted: boolean
  mark: () => void
  notice: React.ReactNode
} {
  const active = useRef(true)
  useEffect(() => { active.current = true; return () => { active.current = false } }, [])
  // どの経路でぶつかったかを持ち、別の経路へ移ったら案内を持ち越さない。
  const [conflictId, setConflictId] = useState('')
  const [error, setError] = useState('')
  const conflicted = conflictId !== '' && conflictId === routeId

  const reload = async () => {
    setError('')
    try {
      const response = await api.entryRoutes.get(routeId)
      if (!response.success) throw new Error('reload_failed')
      if (!active.current) return
      setConflictId('')
      onLatest(response.data)
    } catch {
      if (active.current) setError('最新の内容を読み込めませんでした。もう一度お試しください。')
    }
  }

  return {
    active, conflicted,
    mark: () => { setError(''); setConflictId(routeId) },
    notice: conflicted ? (
      <NoticeStack>
        <SaveConflictBand title="ほかの人が先にこの友だち追加URLを保存しました" description="この操作はまだ反映していません。最新を読み込み、内容を確かめてからもう一度お試しください。" onReload={reload} />
        {error ? <Notice tone="danger" role="alert">{error}</Notice> : null}
      </NoticeStack>
    ) : null,
  }
}
