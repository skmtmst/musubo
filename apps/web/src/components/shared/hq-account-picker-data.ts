'use client'
import { useEffect, useRef, useState } from 'react'
import type { Folder } from '@line-crm/shared'
import { api } from '@/lib/api'

export type HqAccountMembership = { folderId: string | null; folder: Folder | null }
export type HqAccountFolders = { folders: Folder[]; membership: Map<string, HqAccountMembership> | null; failed: boolean }

/** 開くたびに所属を読み、失敗や前回の応答を未分類と取り違えない。 */
export function useHqAccountFolders(enabled: boolean): HqAccountFolders {
  const active = useRef(enabled), generation = useRef(0)
  if (active.current !== enabled) { active.current = enabled; generation.current += 1 }
  const [result, setResult] = useState<(HqAccountFolders & { generation: number }) | null>(null)
  useEffect(() => {
    if (!enabled) return
    let current = true
    const token = generation.current
    void Promise.resolve().then(() => Promise.all([api.lineAccounts.list(), api.lineAccountFolders.list()])).then(([accounts, response]) => {
      if (!accounts?.success || !response?.success) throw new Error('アカウントのフォルダを読み込めませんでした。')
      if (!current || token !== generation.current) return
      const folders = [...response.data.folders].sort((a, b) => a.displayOrder - b.displayOrder)
      const byId = new Map(folders.map(folder => [folder.id, folder]))
      const membership = new Map(accounts.data.map(account => [account.id, {
        folderId: account.folderId ?? null,
        folder: account.folderId ? byId.get(account.folderId) ?? account.folder ?? null : null,
      }]))
      setResult({ generation: token, folders, membership, failed: false })
    }).catch(() => { if (current && token === generation.current) setResult({ generation: token, folders: [], membership: null, failed: true }) })
    return () => { current = false }
  }, [enabled])
  return result?.generation === generation.current ? result : { folders: [], membership: null, failed: false }
}
