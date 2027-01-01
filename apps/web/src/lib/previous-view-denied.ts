import { useCallback, useSyncExternalStore } from 'react'
import { ApiError } from './api/transport/errors'
import { forgetAccountDeviceSnapshots } from './device-read-snapshot'
import { readPreviousViewOwner } from './previous-view-owner'

/*
 * 前回の表示を出してはいけないと分かったアカウントの印。
 * 口が「見る権限がない」と返したら、通信の失敗とは分けて、そのアカウントの控えを全部捨て、出している前回の表示もその場で隠す。
 * 印は画面を開き直すまで残し、読み直しの途中や後の通信の失敗で前回の表示へ戻さない。その間は新しい控えも残さない。
 */
const denied = new Set<string>()
const listeners = new Set<() => void>()
const markOf = (accountId: string) => `${accountId}|${readPreviousViewOwner() ?? ''}`

export const isViewDenied = (error: unknown): boolean => error instanceof ApiError && (error.status === 401 || error.status === 403)

export function denyPreviousView(accountId: string): void {
  forgetAccountDeviceSnapshots(accountId)
  const mark = markOf(accountId)
  if (denied.has(mark)) return
  denied.add(mark)
  for (const listener of listeners) listener()
}

export const isPreviousViewDenied = (accountId: string | null): boolean => Boolean(accountId && denied.has(markOf(accountId)))

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function usePreviousViewDenied(accountId: string | null): boolean {
  return useSyncExternalStore(subscribe, useCallback(() => isPreviousViewDenied(accountId), [accountId]), () => false)
}
