import { useMemo } from 'react'
import type { AccountStyle } from '@line-crm/shared'
import { rememberedAccountStyle } from '@/hooks/use-account-style'
import { forgetDeviceSnapshot, readDeviceSnapshot, writeDeviceSnapshot } from './device-read-snapshot'
import { isPreviousViewDenied, usePreviousViewDenied } from './previous-view-denied'
import { readPreviousViewOwner, usePreviousViewOwner } from './previous-view-owner'

/*
 * 前にホームの業種ダッシュボードを開けた印。
 * 登録の状態と業種を確かめる通信を待つ間に、前回の数字を先に出してよいかだけを決める。
 * 同じ本人・同じ権限が、同じアカウントの登録と業種の両方を確かめて開けた時にだけ残す。数字そのものは持たない。
 */
const MAX_AGE = 12 * 60 * 60 * 1000
type PreviousHome = { style: AccountStyle }
const keyOf = (accountId: string, owner: string) => `home:${accountId}|${owner}|`

/** 確かめ終わる前に出してよい業種。分からない・別の人・権限が変わった・業種が変わった時は null。 */
export function usePreviousHome(accountId: string | null): AccountStyle | null {
  const owner = usePreviousViewOwner()
  const denied = usePreviousViewDenied(accountId)
  return useMemo(() => {
    if (!accountId || !owner || denied) return null
    const style = readDeviceSnapshot<PreviousHome>(keyOf(accountId, owner), MAX_AGE)?.value?.style
    return style && style === rememberedAccountStyle(accountId) ? style : null
  }, [accountId, owner, denied])
}

export function rememberHome(accountId: string, style: AccountStyle): void {
  const owner = readPreviousViewOwner()
  if (owner && !isPreviousViewDenied(accountId)) writeDeviceSnapshot<PreviousHome>(keyOf(accountId, owner), { style })
}

export function forgetHome(accountId: string): void {
  const owner = readPreviousViewOwner()
  if (owner) forgetDeviceSnapshot(keyOf(accountId, owner))
}
