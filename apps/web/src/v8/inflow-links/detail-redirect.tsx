'use client'

import { useState } from 'react'
import type { EntryRoute } from '@line-crm/shared'
import { api } from '@/lib/api'
import { describeApiFailure } from '@/components/shared/api-error-message'
import Button from '@/components/shared/button'
import ConfirmDialog from '@/components/shared/confirm-dialog'
import Notice from '@/components/shared/notice'
import { givesCoupon, redirectTarget } from './redirect-target'
import { ROUTE_CONFLICT_REASON, isRouteVersionConflict, useRouteConflict } from './use-route-conflict'

/** 別リンクへ送っている経路の知らせと、送るのをやめる確認。送り先が無い経路では何も出さない。 */
export default function RouteRedirectNotice({ route, routes, canEdit, lock, onReleased, onLatest }: {
  route: EntryRoute
  /** 送り先の名前を引く一覧。 */
  routes: EntryRoute[]
  canEdit: boolean
  lock?: string
  onReleased: (route: EntryRoute) => void
  /** ほかの人の変更とぶつかった時に読んだ、最新の経路。 */
  onLatest: (route: EntryRoute) => void
}) {
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const { active, conflicted, mark, notice } = useRouteConflict(route.id, onLatest)
  const target = redirectTarget(route.redirectUrl, routes)
  if (!target) return null

  const page = target.kind === 'page'
  const name = target.kind === 'route' ? target.route.name : page ? target.url : '送り先の名前を確認できません'
  const place = page ? '別のページ' : '別リンク'
  const quoted = target.kind === 'route' ? `「${name}」` : page ? 'このページ' : '送り先'
  // 止めている経路とクーポンを渡す経路は、転送先があってもお客さまを送らない。
  const waiting = !route.isActive ? '受付を止めているため' : givesCoupon(route) ? 'クーポンを渡すURLのため' : ''
  const targetStopped = target.kind === 'route' && !target.route.isActive
  const heading = waiting ? `${place}へ送る設定があります（${name}）` : `${place}へ送っています（${name}）`
  const message = waiting ? `${waiting}、いまは送っていません。`
    : targetStopped ? `${quoted}は受付を止めているため、いまは友だち追加できません。送り先を変えるか、送るのをやめてください。`
      : page ? 'このURLやQRコードを開いたお客さまはそのページへ進み、友だち追加には進みません。'
        : `このURLやQRコードを開いたお客さまは${quoted}の友だち追加へ進み、人数も送り先に数えます。`
  const before = target.kind === 'route' ? `「${name}」` : page ? '別のページ' : 'いまの送り先'
  const consequence = !route.isActive ? `受付を再開したあと、このURLやQRコードを開いたお客さまは、${before}ではなく「${route.name}」の友だち追加へ進みます。`
    : givesCoupon(route) ? 'お客さまに見えるものは変わりません。クーポンの受け取りも、いまのまま続きます。'
      : `このURLやQRコードを開いたお客さまは、${before}ではなく「${route.name}」の友だち追加へ進みます。`

  const release = async () => {
    if (busy || conflicted) return
    setBusy(true)
    setError('')
    try {
      const response = await api.entryRoutes.update(route.id, { redirectUrl: null, expectedUpdatedAt: route.updatedAt })
      if (!active.current) return
      if (!response.success) throw new Error(response.error)
      setAsking(false)
      onReleased(response.data ?? { ...route, redirectUrl: null })
    } catch (cause) {
      if (!active.current) return
      if (isRouteVersionConflict(cause)) mark()
      else setError(describeApiFailure(cause, '送るのをやめる操作'))
    } finally {
      if (active.current) setBusy(false)
    }
  }

  return (
    <>
      <Notice tone={targetStopped && !waiting ? 'warn' : 'info'} role="note" aria-label="別リンクへの転送" heading={heading} message={message}
        action={<Button lockedReason={lock} disabled={!canEdit && !lock} onClick={() => { setError(''); setAsking(true) }}>送るのをやめる</Button>} />
      <ConfirmDialog open={asking} title={`「${route.name}」から${place}へ送るのをやめますか？`} description={consequence}
        confirmLabel="送るのをやめる" busy={busy} error={error || undefined} confirmDisabled={conflicted} confirmDisabledReason={ROUTE_CONFLICT_REASON}
        onConfirm={() => release()} onCancel={() => { if (!busy) setAsking(false) }}>{notice}</ConfirmDialog>
    </>
  )
}
