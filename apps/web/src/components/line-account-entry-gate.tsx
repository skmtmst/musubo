'use client'

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useRouter } from 'next/navigation'
import TargetMissing from '@/components/shared/target-missing'
import PagePending from '@/components/templates/page-pending'
import { isLineAccountEntryConfirmed, markLineAccountEntryReady, resolveLineAccountEntry } from '@/lib/line-account-entry'
import { forgetHome, usePreviousHome } from '@/lib/previous-home'
import { denyPreviousView } from '@/lib/previous-view-denied'
import { useIsStoreDevice } from '@/lib/store-device-identity'

export default function LineAccountEntryGate({ accountId, allowHandover = false, previousHome = false, children }: {
  accountId: string
  allowHandover?: boolean
  /** ホームだけ：同じ本人が前に開けたアカウントなら、確かめている間も前回の表示を出す。 */
  previousHome?: boolean
  children: ReactNode
}) {
  const { replace } = useRouter()
  const storeDevice = useIsStoreDevice()
  const showPrevious = usePreviousHome(previousHome && !allowHandover ? accountId : null) !== null
  const [status, setStatus] = useState<'pending' | 'dashboard' | 'unavailable' | 'error'>(() => !allowHandover && isLineAccountEntryConfirmed(accountId) ? 'dashboard' : 'pending')
  const confirmed = useRef(status === 'dashboard')
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    if (!accountId || storeDevice || confirmed.current) return
    let active = true
    void resolveLineAccountEntry(accountId).then((result) => {
      if (!active) return
      if (result.destination === 'unavailable') denyPreviousView(accountId)
      else if (result.destination !== 'dashboard') forgetHome(accountId)
      if ('href' in result) {
        if (allowHandover && result.destination === 'handover') setStatus('dashboard')
        else replace(result.href)
      } else setStatus(result.destination)
    }).catch(() => { if (active) setStatus('error') })
    return () => { active = false }
  }, [accountId, allowHandover, replace, retry, storeDevice])

  useLayoutEffect(() => {
    if ((storeDevice || status === 'dashboard') && !allowHandover && accountId) {
      return markLineAccountEntryReady(accountId)
    }
  }, [accountId, allowHandover, status, storeDevice])

  if (storeDevice && accountId) return <>{children}</>
  // 確かめた印（markLineAccountEntryReady）は確かめ終わるまで付けないので、ガイドや設定の読み込みは始まらない。
  if (status === 'dashboard' || (status === 'pending' && showPrevious)) return <>{children}</>
  if (!accountId || status === 'unavailable') return <TargetMissing pageHeading={allowHandover} kind="not-found" title="登録を再開できませんでした"
    description="アカウントの状態が変わったため、LINEアカウントの一覧で確認してください。"
    backHref="/hq" backLabel="アカウント一覧へ" />
  if (status === 'error') return <PagePending title={allowHandover ? 'LINEアカウントを登録' : undefined} stage="handover" failed errorTitle="登録の状態を確認できませんでした"
    onRetry={() => { setStatus('pending'); setRetry(value => value + 1) }} />
  return <PagePending title={allowHandover ? 'LINEアカウントを登録' : undefined} stage="handover" loadingTitle="登録の状態を確認しています" />
}
