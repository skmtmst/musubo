'use client'

import { useSyncExternalStore } from 'react'
import { readPermissionSessionSnapshot, SESSION_SNAPSHOT_CHANGED } from './session-snapshot'

/**
 * 「運用状態」（/emergency）を見せる相手。
 *
 * 健全性チェック・更新履歴・緊急コントロール・セキュリティの見張りは運営向けの画面なので、
 * musubo の運営が運営コンソールから代理で入っている時だけ入口を出す。
 * 店の人（オーナー・管理者・担当者・閲覧のみ）には、設定の一覧・ダッシュボード・お知らせ・
 * アカウント詳細・権限の表のどこにも出さない。
 */
export const OPS_STATUS_PATH = '/emergency'

/** いま運営が代理で入っているか（＝運用状態の入口を出してよいか）。 */
export function opsStatusVisible(): boolean {
  return Boolean(readPermissionSessionSnapshot()?.impersonation)
}

const subscribe = (listener: () => void) => {
  window.addEventListener(SESSION_SNAPSHOT_CHANGED, listener)
  return () => window.removeEventListener(SESSION_SNAPSHOT_CHANGED, listener)
}
const serverSnapshot = () => false

/** 代理の開始・終了に合わせて描き直す版。 */
export function useOpsStatusVisible(): boolean {
  return useSyncExternalStore(subscribe, opsStatusVisible, serverSnapshot)
}
