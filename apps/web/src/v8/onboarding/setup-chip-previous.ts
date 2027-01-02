import { useCallback, useEffect, useMemo, useState } from 'react'
import type { AccountStyle } from '@line-crm/shared'
import { ACCOUNT_STYLE_UPDATED } from '@/hooks/use-account-style'
import { forgetDeviceSnapshot, readDeviceSnapshot, writeDeviceSnapshot } from '@/lib/device-read-snapshot'
import { FEATURE_SETTINGS_UPDATED_EVENT, type FeatureSettingsUpdate } from '@/lib/feature-settings-event'
import { isViewDenied, usePreviousViewDenied } from '@/lib/previous-view-denied'
import { readPreviousViewOwner } from '@/lib/previous-view-owner'
import { readSelectedRestaurantStore } from '@/lib/restaurant-selected-store'

/*
 * 札「はじめの設定 N/M」の前回の数（この端末に12時間）。
 * 画面を直接開いた時、最初の答えが届くまでの間だけ札に出す。ガイドの進行や済みの判定には使わない。
 * 同じ本人・同じ権限・同じアカウントの数だけを読み、関係する保存をしたらその場で捨てる（古い数を出さない）。
 * 飲食の数は選んでいる店ごとの集計なので、サーバーで選んでいる店が控えの店と同じと確かめるまで出さない。
 */
const MAX_AGE = 12 * 60 * 60 * 1000
export type PreviousSetupCount = { done: number; total: number }
/** storeId は飲食だけ。店の無い業種は null。 */
type StoredCount = PreviousSetupCount & { storeId: string | null }

/** サーバーで選んでいる店。店が無い・読めない時は null。札はどの画面にも出るので、飲食の大きな口は読み込まない。 */
async function readSelectedStore(accountId: string): Promise<string | null> {
  try {
    const response = await readSelectedRestaurantStore(accountId)
    return response.success ? response.data.selectedStore?.id ?? null : null
  } catch { return null }
}

function isUnfinished(value: unknown): value is PreviousSetupCount {
  const count = value as Partial<PreviousSetupCount> | null | undefined
  return Boolean(count && Number.isSafeInteger(count.done) && Number.isSafeInteger(count.total) && count.done! >= 0 && count.done! < count.total!)
}

export function usePreviousSetupCount(accountId: string | null, latest: {
  /** 最初の答えを待っている間か。失敗した時・届いた後は false。 */
  waiting: boolean
  /** 読めて確かめられた数。読めなかった項目がある時・読み直し中は null。 */
  confirmed: PreviousSetupCount | null
  dismissed: boolean | null
  style: AccountStyle | null
  /** 進み具合の読み取りの失敗。見る権限が無いと返った時は控えを捨てる。 */
  error: unknown
}): { previous: PreviousSetupCount | null; forget: () => void } {
  // 本人が変わった時は GuideHost が描き直すので、描くたびに今の本人を読む。
  const owner = readPreviousViewOwner()
  const key = accountId && owner ? `setup-chip:${accountId}|${owner}|` : null
  const [revision, setRevision] = useState(0)
  const viewDenied = usePreviousViewDenied(accountId)
  const stored = useMemo(() => {
    // 捨てた後に読み直すための合図。
    void revision
    const value = key ? readDeviceSnapshot<Partial<StoredCount>>(key, MAX_AGE)?.value : null
    const storeId = value?.storeId
    return isUnfinished(value) && (storeId === null || typeof storeId === 'string') ? { done: value.done, total: value.total, storeId } : null
  }, [key, revision])
  const forget = useCallback(() => {
    if (!key) return
    forgetDeviceSnapshot(key)
    setRevision((value) => value + 1)
  }, [key])
  const done = latest.confirmed?.done ?? null
  const total = latest.confirmed?.total ?? null
  const { dismissed, waiting, style } = latest
  const denied = isViewDenied(latest.error)
  useEffect(() => { if (denied) forget() }, [denied, forget])
  const storedStoreId = stored?.storeId ?? null
  const [selected, setSelected] = useState<{ key: string; id: string | null } | null>(null)
  useEffect(() => {
    if (!key || !accountId || !waiting || !storedStoreId) return
    let active = true
    setSelected(null)
    void readSelectedStore(accountId).then((id) => { if (active) setSelected({ key, id }) })
    return () => { active = false }
  }, [key, accountId, waiting, storedStoreId])
  const sameStore = storedStoreId === null || (selected !== null && selected.key === key && selected.id === storedStoreId)
  useEffect(() => {
    if (!key || !accountId || viewDenied) return
    if (dismissed === true) { forgetDeviceSnapshot(key); return }
    if (done === null || total === null || dismissed !== false) return
    if (!isUnfinished({ done, total }) || !style) { forgetDeviceSnapshot(key); return }
    const save = (storeId: string | null) => writeDeviceSnapshot<StoredCount>(key, { done, total, storeId })
    if (style !== 'restaurant') { save(null); return }
    // どの店の数かを確かめられた時だけ残す。確かめている間は前の数も残さない。
    forgetDeviceSnapshot(key)
    let active = true
    void readSelectedStore(accountId).then((id) => { if (active && id) save(id) })
    return () => { active = false }
  }, [key, accountId, viewDenied, style, done, total, dismissed])
  useEffect(() => {
    const styleSaved = (event: Event) => { if ((event as CustomEvent<{ accountId: string }>).detail?.accountId === accountId) forget() }
    const featureSaved = (event: Event) => {
      const target = (event as CustomEvent<FeatureSettingsUpdate>).detail?.accountId
      if (!target || target === accountId) forget()
    }
    window.addEventListener(ACCOUNT_STYLE_UPDATED, styleSaved)
    window.addEventListener(FEATURE_SETTINGS_UPDATED_EVENT, featureSaved)
    return () => {
      window.removeEventListener(ACCOUNT_STYLE_UPDATED, styleSaved)
      window.removeEventListener(FEATURE_SETTINGS_UPDATED_EVENT, featureSaved)
    }
  }, [accountId, forget])
  const shown = waiting && stored && sameStore && !denied && !viewDenied
  return { previous: shown ? { done: stored.done, total: stored.total } : null, forget }
}
