import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Skeleton } from '@/components/shared/skeleton'
import { readDeviceSnapshot, writeDeviceSnapshot } from '@/lib/device-read-snapshot'
import { isPreviousViewDenied } from '@/lib/previous-view-denied'
import { usePreviousViewOwner } from '@/lib/previous-view-owner'
import styles from './style-dashboard.module.css'

/*
 * 「はじめにやること」の場所取り。
 * 案内は答えが遅いことがあり、後から入ると本文を下へ押す。前に出した時の高さをこの端末に覚え、
 * 同じ本人・同じ権限・同じアカウント・同じ窓の幅で開いた時は、その分を空けて本文を先に出す。
 * 高さが分からない時は null を返し、画面は案内が決まるまで本文を待たせる。
 */
const MAX_AGE = 12 * 60 * 60 * 1000
/** 開閉の動きが終わってから測る。 */
const SETTLE_MS = 600
type Slot = { height: number; width: number }

export const introSlotKey = (accountId: string, owner: string, style: string) => `dashboard-intro:${accountId}|${owner}|${style}`

function heightOf(value: unknown): number | null {
  const slot = value as Partial<Slot> | null | undefined
  if (!slot || slot.width !== window.innerWidth) return null
  return Number.isFinite(slot.height) && slot.height! >= 0 && slot.height! <= 2000 ? slot.height! : null
}

export function useIntroSlot({ accountId, style, waiting, failed, shape }: {
  accountId: string
  style: string
  /** 案内の答えを待っている間か。 */
  waiting: boolean
  failed: boolean
  /** 高さが変わり得る中身の印（開閉・済みの数）。変わったら測り直す。 */
  shape: string
}) {
  const owner = usePreviousViewOwner()
  const key = accountId && owner ? introSlotKey(accountId, owner, style) : null
  const scope = `${accountId}|${style}`
  // 一度案内が決まったら、同じ対象の読み直しでは場所取りへ戻さない。
  const [settled, setSettled] = useState<string | null>(null)
  useEffect(() => { if (!waiting) setSettled(scope) }, [waiting, scope])
  const stored = useMemo(() => (key ? heightOf(readDeviceSnapshot<unknown>(key, MAX_AGE)?.value) : null), [key])
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!key || waiting || failed || isPreviousViewDenied(accountId)) return
    const timer = setTimeout(() => {
      const boxes = [...(ref.current?.children ?? [])].map((child) => child.getBoundingClientRect())
      const height = boxes.length ? Math.max(...boxes.map((box) => box.bottom)) - Math.min(...boxes.map((box) => box.top)) : 0
      writeDeviceSnapshot<Slot>(key, { height: Math.round(height), width: window.innerWidth })
    }, SETTLE_MS)
    return () => clearTimeout(timer)
  }, [key, accountId, waiting, failed, shape])
  return { ref, reserved: waiting && settled !== scope ? stored : null }
}

/** 場所取りの間は同じ高さの骨組み、決まったら案内そのもの。 */
export function IntroSlot({ slot, children }: { slot: ReturnType<typeof useIntroSlot>; children: ReactNode }) {
  if (slot.reserved === 0) return null
  if (slot.reserved !== null) return <div aria-busy="true" data-intro-slot="waiting" style={{ height: slot.reserved }}><Skeleton width="100%" height="100%" className={styles.introBone} /></div>
  return <div ref={slot.ref} className={styles.introSlot}>{children}</div>
}
