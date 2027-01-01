import { useCallback, useEffect, useMemo, useState } from 'react'
import { ACCOUNT_STYLE_UPDATED } from '@/hooks/use-account-style'
import { forgetDeviceSnapshot, readDeviceSnapshot, writeDeviceSnapshot } from '@/lib/device-read-snapshot'
import { FEATURE_SETTINGS_UPDATED_EVENT, type FeatureSettingsUpdate } from '@/lib/feature-settings-event'
import { readPreviousViewOwner } from '@/lib/previous-view-owner'

/*
 * 札「はじめの設定 N/M」の前回の数（この端末に12時間）。
 * 画面を直接開いた時、最初の答えが届くまでの間だけ札に出す。ガイドの進行や済みの判定には使わない。
 * 同じ本人・同じ権限・同じアカウントの数だけを読み、関係する保存をしたらその場で捨てる（古い数を出さない）。
 */
const MAX_AGE = 12 * 60 * 60 * 1000
export type PreviousSetupCount = { done: number; total: number }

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
}): { previous: PreviousSetupCount | null; forget: () => void } {
  // 本人が変わった時は GuideHost が描き直すので、描くたびに今の本人を読む。
  const owner = readPreviousViewOwner()
  const key = accountId && owner ? `setup-chip:${accountId}|${owner}|` : null
  const [revision, setRevision] = useState(0)
  const previous = useMemo(() => {
    // 捨てた後に読み直すための合図。
    void revision
    const stored = key ? readDeviceSnapshot<unknown>(key, MAX_AGE)?.value : null
    return isUnfinished(stored) ? { done: stored.done, total: stored.total } : null
  }, [key, revision])
  const forget = useCallback(() => {
    if (!key) return
    forgetDeviceSnapshot(key)
    setRevision((value) => value + 1)
  }, [key])
  const done = latest.confirmed?.done ?? null
  const total = latest.confirmed?.total ?? null
  const { dismissed, waiting } = latest
  useEffect(() => {
    if (!key) return
    if (dismissed === true) { forgetDeviceSnapshot(key); return }
    if (done === null || total === null || dismissed !== false) return
    if (isUnfinished({ done, total })) writeDeviceSnapshot<PreviousSetupCount>(key, { done, total })
    else forgetDeviceSnapshot(key)
  }, [key, done, total, dismissed])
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
  return { previous: waiting ? previous : null, forget }
}
