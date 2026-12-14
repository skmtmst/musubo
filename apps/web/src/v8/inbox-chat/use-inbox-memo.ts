'use client'
import { useCallback, useRef, useState, useEffect, type SetStateAction } from 'react'
import type { ChatDetail } from '@/lib/api'
import { useListSnapshot } from '@/lib/use-list-snapshot'
type Draft = { text: string; baseNotes: string; revision?: number }
/** 下書きと編集開始版を店・会話ごとに持ち、定期取得で未保存メモを置き換えない。 */
export function useInboxMemo(accountId: string | null | undefined, chatId: string | null, detail: ChatDetail | null) {
  const key = JSON.stringify([accountId ?? '', chatId])
  const { value: showMemoEditor, setValue: setShowMemoEditor } = useListSnapshot(key, false)
  const [drafts, setDrafts] = useState<Map<string, Draft>>(() => new Map())
  const live = detail?.id === chatId ? detail : null
  const record = drafts.get(key)
  const initial: Draft = { text: live?.notes ?? '', baseNotes: live?.notes ?? '', revision: live?.revision }
  const memoConflictNotes = record && record.text !== record.baseNotes && live && record.baseNotes !== (live.notes ?? '') && record.text !== (live.notes ?? '') ? (live.notes ?? '') : null
  const current = record && record.text !== record.baseNotes && (!live || record.text !== (live.notes ?? '')) ? record : live ? initial : record ?? initial
  const setMemoDraft = useCallback((update: SetStateAction<string>) => setDrafts(previous => {
    const stored = previous.get(key)
    const base = stored && stored.text !== stored.baseNotes ? stored : initial
    return new Map(previous).set(key, { ...base, text: typeof update === 'function' ? update(base.text) : update })
  // eslint-disable-next-line react-hooks/exhaustive-deps -- 値の基準は店・会話とサーバーのメモ/版
  }), [key, live?.notes, live?.revision])
  const resetMemoDraft = useCallback(() => setDrafts(previous => { const next = new Map(previous); next.delete(key); return next }), [key])
  const discardAllMemos = () => setDrafts(new Map())
  const hasUnsavedMemos = [...drafts.entries()].some(([owner, draft]) => draft.text !== draft.baseNotes && !(owner === key && live && draft.text === (live.notes ?? '')))
  useEffect(() => {
    if (!live) return
    setDrafts(previous => { const draft = previous.get(key); return draft && draft.text !== draft.baseNotes && draft.text === (live.notes ?? '') ? new Map(previous).set(key, { text: draft.text, baseNotes: draft.text, revision: live.revision }) : previous })
  // eslint-disable-next-line react-hooks/exhaustive-deps -- 現在の店・会話の保存内容が一致した時だけ確定する
  }, [key, live?.notes, live?.revision])
  const acceptMemoSaved = (accountId: string | null, chatId: string, text: string, revision: number) => setDrafts(previous => new Map(previous).set(JSON.stringify([accountId ?? '', chatId]), { text, baseNotes: text, revision }))
  const memoPopoverRef = useRef<HTMLDivElement>(null)
  const previousMode = useRef({ key, open: false })
  useEffect(() => {
    const previous = previousMode.current; previousMode.current = { key, open: showMemoEditor }
    if (!showMemoEditor) { if (previous.key === key && previous.open) document.getElementById('inbox-compose-reply-tab')?.focus(); return }
    const frame = requestAnimationFrame(() => memoPopoverRef.current?.querySelector('textarea')?.focus())
    return () => cancelAnimationFrame(frame)
  }, [showMemoEditor, key])
  return { showMemoEditor, setShowMemoEditor, memoDraft: current.text, setMemoDraft, memoRevision: live && record?.baseNotes === (live.notes ?? '') ? live.revision : current.revision, memoConflictNotes, acceptMemoSaved, resetMemoDraft, discardAllMemos, hasUnsavedMemos, memoPopoverRef }
}
