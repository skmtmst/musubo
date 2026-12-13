'use client'
import { notifyToast, notifySaved } from '@/components/shared/toast'
import { useSaveFormErrors } from '@/components/shared/save-form-errors'
import { japaneseDetailOf } from '@/components/shared/api-error-message'
import { readStaffIdentity, effectiveStaffRole } from '@/lib/staff-identity-state'
import { readPermissionSessionSnapshot } from '@/lib/session-snapshot'
import { isLineChat } from './inbox-channel-identity'
import { useInboxMemo } from './use-inbox-memo'
import { ApiError, api, fetchApi, type ChatDetail as ApiChatDetail, type ChatListItem } from '@/lib/api';
import { UNANSWERED_REFRESH_EVENT } from '@/lib/events';
import { runOptimistic } from '@/lib/undoable';
import type { Dispatch, SetStateAction } from 'react';
import { useCallback, useEffect, useState, useRef } from 'react';
import { Chat } from './inbox-model';
import { useStaffRole } from '@/lib/staff-role';
import { canEditFeature } from '@/lib/staff-capability';

type Options = {
  saveErrors?: Pick<ReturnType<typeof useSaveFormErrors>, 'capture'>
  selectedAccountId?: string | null
  chatDetail: ApiChatDetail | null
  selectedChatId: string | null
  loadChatDetail: (chatId: string) => Promise<void>
  loadChats: () => Promise<void>
  setError: Dispatch<SetStateAction<string>>
  setChatDetail: Dispatch<SetStateAction<ApiChatDetail | null>>
  setChats: Dispatch<SetStateAction<ChatListItem[]>>
}

export function useInboxActions({ chatDetail, selectedAccountId, selectedChatId, loadChatDetail, loadChats, setError, setChatDetail, setChats, saveErrors: suppliedSaveErrors }: Options) {
  const localSaveErrors = useSaveFormErrors()
  const saveErrors = suppliedSaveErrors ?? localSaveErrors
  const staffRole = useStaffRole()
  const memoSaveLockRef = useRef(false)
  const currentScope = useRef({ accountId: selectedAccountId, chatId: selectedChatId })
  currentScope.current = { accountId: selectedAccountId, chatId: selectedChatId }

  const { showMemoEditor, setShowMemoEditor, memoDraft, setMemoDraft, memoRevision, memoConflictNotes, acceptMemoSaved, resetMemoDraft, discardAllMemos, hasUnsavedMemos, memoPopoverRef } = useInboxMemo(selectedAccountId, selectedChatId, chatDetail)
  const [memoSaving, setMemoSaving] = useState(false)
  const [memoError, setMemoError] = useState('')
  const [attentionSaving, setAttentionSaving] = useState(false)
  useEffect(() => setMemoError(''), [selectedAccountId, selectedChatId])

  /*
   * 対応状況の切替は取り消せる軽い操作。押した瞬間に画面へ反映して
   * 裏で保存する（★管理画面 sTJsh §1）。失敗したら元の状況へ戻す。
   */
  const handleStatusUpdate = (newStatus: Chat['status']) => {
    if (!selectedChatId || !chatDetail) return
    const chatId = selectedChatId
    const previous = chatDetail.status
    const revision = chatDetail.revision
    const apply = (status: Chat['status']) => {
      setChatDetail((current) => (current?.id === chatId ? { ...current, status } : current))
      setChats((prev) => prev.map((chat) => (isLineChat(chat) && chat.id === chatId ? { ...chat, status } : chat)))
    }
    apply(newStatus)
    runOptimistic({
      request: () => api.chats.update(chatId, { status: newStatus, revision }),
      revert: () => apply(previous),
      failureMessage: '対応状況を変えられませんでした。',
      retry: () => handleStatusUpdate(newStatus),
      onSuccess: () => {
        loadChatDetail(chatId)
        loadChats()
        // 対応済み/未読の切替は未対応バッジに影響するので即時更新させる
        window.dispatchEvent(new Event(UNANSWERED_REFRESH_EVENT))
      },
    })
  }

  /** 友だち一覧と同じ「注目」を受信箱の★から切り替える。 */
  const handleAttentionUpdate = async () => {
    if (!chatDetail || attentionSaving || !canEditFeature('/friends', staffRole)) return
    const updatingChatId = chatDetail.id
    const updatingFriendId = chatDetail.friendId
    const next = !chatDetail.isAttention
    const apply = (isAttention: boolean) => {
      setChatDetail((current) => current?.id === updatingChatId ? { ...current, isAttention } : current)
      setChats((current) => current.map((chat) => isLineChat(chat) && chat.friendId === updatingFriendId ? { ...chat, isAttention } : chat))
    }
    setAttentionSaving(true)
    apply(next)
    try {
      // 友だちの現行改訂値を読んでから送り、他者との競合を上書きしない。
      const detail = await fetchApi<{ success: boolean; data: { updatedAt: string } }>(
        `/api/friends/${chatDetail.friendId}`,
      )
      if (!detail?.success || typeof detail.data?.updatedAt !== 'string' || !detail.data.updatedAt.trim()) throw new Error('friend_version_unavailable')
      const saved = await fetchApi<{ success: boolean; data: unknown }>(
        `/api/friends/${chatDetail.friendId}/metadata?expectedUpdatedAt=${encodeURIComponent(detail.data.updatedAt)}`,
        { method: 'PUT', body: JSON.stringify({ __attention: next ? '1' : null }) },
      )
      if (!saved?.success) throw new Error('attention_update_failed')
      apply(next)
    } catch (error) {
      apply(!next)
      if (error instanceof ApiError && error.status === 409) {
        setError('ほかの変更が先に保存されました。最新の状態で確認してもう一度お試しください。')
      } else {
        setError('注目の変更に失敗しました。時間をおいて、もう一度お試しください。')
      }
    } finally {
      setAttentionSaving(false)
    }
  }

  /*
   * 内部メモの紙を閉じる。Escape・キャンセル・フォーカス戻しで共通利用するため1か所に集約する。
   */
  const closeMemoEditor = useCallback(() => {
    resetMemoDraft()
    setMemoError('')
    setShowMemoEditor(false)
  }, [resetMemoDraft, setShowMemoEditor])

  const handleSaveMemo = async (overwrite?: { revision: number; notes: string; draft: string }) => {
    if (currentScope.current.accountId !== selectedAccountId || currentScope.current.chatId !== selectedChatId) return
    if (overwrite && (chatDetail?.revision !== overwrite.revision || (chatDetail.notes ?? '') !== overwrite.notes || memoDraft !== overwrite.draft)) {
      setMemoError('確認中に社内メモが更新されました。最新の内容をもう一度確認してください。')
      return
    }
    if (memoConflictNotes !== null && !overwrite) return
    if (!selectedAccountId || !selectedChatId || !chatDetail || chatDetail.id !== selectedChatId || typeof memoRevision !== 'number' || !readStaffIdentity() || effectiveStaffRole(readStaffIdentity()) === 'viewer' || memoSaveLockRef.current || !staffRole || !canEditFeature('/chats', staffRole) || readPermissionSessionSnapshot()?.impersonation) return
    memoSaveLockRef.current = true
    /*
     * 保存を始めた会話と版を固定する。応答を待つ間に別の
     * 会話・アカウントへ切り替わっても、その画面へ結果を書き込まない。
     */
    const savingChatId = selectedChatId
    const savingAccountId = selectedAccountId
    const savingRevision = overwrite?.revision ?? memoRevision
    const notes = memoDraft.trim()
    setMemoSaving(true)
    setMemoError('')
    try {
      const response = await api.chats.update(savingChatId, {
        notes,
        revision: savingRevision,
      })
      if (!response.success) throw new Error(response.error || '内部メモを保存できませんでした。時間をおいて、もう一度お試しください。')
      // 返ってきた版を採用する。古い版のまま次の保存を送ると409になる。
      setChatDetail((current) => currentScope.current.accountId === savingAccountId && current && current.id === savingChatId
        ? { ...current, notes: response.data?.notes ?? notes, revision: response.data.revision }
        : current)
      setChats((current) => currentScope.current.accountId === savingAccountId ? current.map((chat) => isLineChat(chat) && chat.id === savingChatId
        ? { ...chat, notes }
        : chat) : current)
      acceptMemoSaved(savingAccountId, savingChatId, response.data?.notes ?? notes ?? '', response.data.revision)
      // 保存対象の下書きは確定し、表示中の相手が同じ時だけ完了を知らせる。
      if (currentScope.current.chatId === savingChatId && currentScope.current.accountId === savingAccountId) {
        notifySaved(`「${chatDetail?.friendName ?? '友だち'}」の内部メモを保存しました`)
      }
    } catch (memoSaveError) {
      if (currentScope.current.chatId === savingChatId && currentScope.current.accountId === savingAccountId) {
        saveErrors.capture(memoSaveError)
        setMemoError(japaneseDetailOf(memoSaveError) || '内部メモを保存できませんでした。時間をおいて、もう一度お試しください。')
        if (memoSaveError instanceof ApiError && memoSaveError.status === 409) await loadChatDetail(savingChatId)
      } else {
        notifyToast(`「${chatDetail.friendName ?? '友だち'}」の社内メモを保存できませんでした。下書きは残っています。元の会話で確認してください。`, { tone: 'error' })
      }
    } finally {
      memoSaveLockRef.current = false
      setMemoSaving(false)
    }
  }

  return { saveErrors, handleSaveMemo, showMemoEditor, setShowMemoEditor, memoDraft, setMemoDraft, memoRevision, memoConflictNotes, acceptMemoSaved, discardAllMemos, hasUnsavedMemos, memoSaving, setMemoSaving, memoError, setMemoError, attentionSaving, setAttentionSaving, handleStatusUpdate, handleAttentionUpdate, closeMemoEditor, memoPopoverRef }
}
