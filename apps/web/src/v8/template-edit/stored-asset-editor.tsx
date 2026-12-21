'use client'

import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { api, type BroadcastMessageAsset } from '@/lib/api'
import { useAccount } from '@/contexts/account-context'
import Button from '@/components/shared/button'
import ListState from '@/components/shared/list-state'
import { TemplateEditFrame } from './frame'

// 同じSetを共有する画面へ通信の開始と完了を通知する。
const writeStores = new WeakMap<Set<string>, ReturnType<typeof createWriteStore>>()
function createWriteStore(pending: Set<string>) {
  let version = 0
  const listeners = new Set<() => void>()
  const notify = () => { version += 1; listeners.forEach(listener => listener()) }
  return {
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    snapshot: () => version,
    add: (key: string) => { pending.add(key); notify() },
    delete: (key: string) => { pending.delete(key); notify() },
  }
}
export function useCouponWriteLock(pending: Set<string>) {
  let store = writeStores.get(pending)
  if (!store) { store = createWriteStore(pending); writeStores.set(pending, store) }
  useSyncExternalStore(store.subscribe, store.snapshot, () => 0)
  return store
}

export type CouponLiveGeneration = {
  initialized: boolean
  active: boolean
  accountId: string | null
  id: string | null
  canMutate: boolean
  epoch: number
}

export function createCouponLiveGeneration(): CouponLiveGeneration {
  return {
    initialized: false,
    active: true,
    accountId: null,
    id: null,
    canMutate: false,
    epoch: 0,
  }
}

type StoredAssetResult =
  | { scope: string; id: string; status: 'ready'; asset: BroadcastMessageAsset }
  | { scope: string; id: string; status: 'missing' }
  | { scope: string; id: string; status: 'error' }

/** A stored coupon is opened through the same editor as a new coupon. */
export default function StoredAssetEditor({
  id,
  canMutate,
  pendingWrites,
  children,
}: {
  id: string
  canMutate?: boolean
  pendingWrites?: Set<string>
  children: (asset: BroadcastMessageAsset) => ReactNode
}) {
  const { selectedAccountId } = useAccount()
  const localPending = useRef(new Set<string>())
  const pending = pendingWrites ?? localPending.current
  const writes = useCouponWriteLock(pending)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  const scopeRef = useRef({ selectedAccountId, id, canMutate, epoch: 0 })
  if (
    scopeRef.current.selectedAccountId !== selectedAccountId
    || scopeRef.current.id !== id
    || scopeRef.current.canMutate !== canMutate
  ) {
    scopeRef.current = { selectedAccountId, id, canMutate, epoch: scopeRef.current.epoch + 1 }
  }

  const [result, setResult] = useState<StoredAssetResult | null>(null)
  const [retrying, setRetrying] = useState(false)
  const [reloadTick, setReloadTick] = useState(0)
  const deferredReloadRef = useRef(false)
  const retryAttemptRef = useRef<object | null>(null)
  const retryLock = selectedAccountId ? JSON.stringify(['coupon-load-retry', selectedAccountId, id]) : ''
  const retryLockHeld = Boolean(retryLock && pending.has(retryLock))
  const retryWaiting = retrying || retryLockHeld

  const active = result?.scope === selectedAccountId && result.id === id ? result : null
  const activeRef = useRef(active)
  activeRef.current = active

  useEffect(() => {
    retryAttemptRef.current = null
    setRetrying(false)
  }, [selectedAccountId, id, canMutate])

  useEffect(() => {
    if (!retryLockHeld && deferredReloadRef.current) {
      deferredReloadRef.current = false
      setReloadTick(value => value + 1)
    }
  }, [retryLockHeld])

  const requestCoupons = (selectedAccountId: string) =>
    api.broadcastMessageAssets.list({ accountId: selectedAccountId, kind: 'coupon' })

  const applyResponse = (
    account: string,
    targetId: string,
    response: Awaited<ReturnType<typeof requestCoupons>>,
  ) => {
    if (!response.success || !Array.isArray(response.data)) {
      setResult({ scope: account, id: targetId, status: 'error' })
      return
    }
    const asset = response.data.find(item => item.id === targetId && (item.lineAccountId === account || item.lineAccountId === null))
    setResult(asset
      ? { scope: account, id: targetId, status: 'ready', asset }
      : { scope: account, id: targetId, status: 'missing' })
  }

  const loadedTargetRef = useRef<{ selectedAccountId: string | null; id: string }>({ selectedAccountId: null, id: '' })
  useEffect(() => {
    if (!selectedAccountId) {
      loadedTargetRef.current = { selectedAccountId: null, id }
      deferredReloadRef.current = false
      return
    }
    const targetChanged =
      loadedTargetRef.current.selectedAccountId !== selectedAccountId
      || loadedTargetRef.current.id !== id
    loadedTargetRef.current = { selectedAccountId, id }
    if (targetChanged) {
      deferredReloadRef.current = false
      setResult(null)
    } else if (activeRef.current?.status === 'ready') {
      deferredReloadRef.current = false
      return
    }
    if (retryLock && pending.has(retryLock)) {
      deferredReloadRef.current = true
      return
    }
    deferredReloadRef.current = false
    let current = true
    const startedEpoch = scopeRef.current.epoch
    const account = selectedAccountId
    const targetId = id
    void requestCoupons(account).then(response => {
      if (!current || !mounted.current || scopeRef.current.epoch !== startedEpoch) return
      applyResponse(account, targetId, response)
    }).catch(() => {
      if (current && mounted.current && scopeRef.current.epoch === startedEpoch) {
        setResult({ scope: account, id: targetId, status: 'error' })
      }
    })
    return () => { current = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedAccountId, id, canMutate, reloadTick])

  const retryLoad = async () => {
    if (!selectedAccountId || retryWaiting) return
    const lock = JSON.stringify(['coupon-load-retry', selectedAccountId, id])
    if (pending.has(lock)) return
    writes.add(lock)
    const token = {}
    retryAttemptRef.current = token
    const startedEpoch = scopeRef.current.epoch
    const account = selectedAccountId
    const targetId = id
    const isCurrent = () => mounted.current && scopeRef.current.epoch === startedEpoch
    setRetrying(true)
    try {
      const response = await requestCoupons(account)
      if (!isCurrent()) return
      applyResponse(account, targetId, response)
    } catch {
      if (isCurrent()) setResult({ scope: account, id: targetId, status: 'error' })
    } finally {
      writes.delete(lock)
      if (mounted.current && retryAttemptRef.current === token) {
        retryAttemptRef.current = null
        setRetrying(false)
      }
    }
  }

  if (active?.status === 'ready') return children(active.asset)
  return <TemplateEditFrame boardId="S6FEuB" title="クーポンを編集する" description="保存されているクーポンを読み込みます。" side={null}>
    {!selectedAccountId ? (
      <ListState
        kind="empty"
        title="LINEアカウントを選んでください"
        description="編集するクーポンがあるLINEアカウントを選んでから開いてください。"
      />
    ) : !active ? (
      <ListState kind="loading" title="クーポンを読み込んでいます" />
    ) : active.status === 'error' ? (
      <ListState
        kind="error"
        title="クーポンを読み込めませんでした"
        description="通信状態を確認して、もう一度読み込んでください。"
        retrying={retryWaiting}
        onRetry={() => { void retryLoad() }}
      />
    ) : (
      <ListState
        kind="empty"
        title="このクーポンは見つかりません"
        description="削除されたか、別のLINEアカウントのものです。一覧から選び直してください。"
        action={<Button type="button" widthReserve="idle" disabled={retryWaiting} busy={retryWaiting} busyLabel="確認しています…" onClick={() => { void retryLoad() }}>もう一度確認する</Button>}
      />
    )}
  </TemplateEditFrame>
}
