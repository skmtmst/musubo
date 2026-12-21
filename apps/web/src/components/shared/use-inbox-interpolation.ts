'use client'
import { useRef, useSyncExternalStore, type RefObject } from 'react'
import { canEditFeature } from '@/lib/staff-capability'
import { effectiveStaffRole, readStaffIdentity, subscribeStaffIdentity, staffIdentityGeneration } from '@/lib/staff-identity-state'
import { useMessageInterpolation } from './interpolation-input'
import type { InsertTextTarget } from './insert-text-field'
import { notifyToast } from './toast'
import type { InterpolationSurface } from '@line-crm/shared'

/** 許可済みの会話応答に付いた所属店だけを使う。ヘッダーが全店でも推測しない。 */
export function useInboxInterpolation({ chatId, friendId, selectedAccountId, conversationAccountId, surface, canEdit, busy = false, target, value, onValueChange, maxLength }: {
  chatId: string | null; friendId: string | null; selectedAccountId: string | null; conversationAccountId: string | null | undefined
  surface: Extract<InterpolationSurface, 'chat' | 'chat_schedule' | 'mobile_chat'>
  canEdit: boolean; busy?: boolean
  target: RefObject<InsertTextTarget | null>; value: string; onValueChange: (next: string) => void; maxLength: number
}) {
  const identity = useSyncExternalStore(subscribeStaffIdentity, readStaffIdentity, () => null)
  const permission = useRef({ identity, revision: 0 })
  if (permission.current.identity !== identity) permission.current = { identity, revision: permission.current.revision + 1 }
  const permissionKey = `${staffIdentityGeneration()}:${permission.current.revision}:${canEdit}`
  const scope = JSON.stringify([selectedAccountId, chatId, friendId, conversationAccountId, surface, permissionKey])
  const mismatch = Boolean(conversationAccountId && selectedAccountId && conversationAccountId !== selectedAccountId)
  const accountId = canEdit && chatId && friendId && !mismatch ? conversationAccountId ?? null : null
  const interpolation = useMessageInterpolation(accountId, surface, { permissionKey: scope })
  const latest = useRef({ canEdit, busy, scope, accountId, value, onValueChange, maxLength })
  latest.current = { canEdit, busy, scope, accountId, value, onValueChange, maxLength }
  const lockedReason = !canEdit ? 'この会話を編集する権限がありません。' : !chatId || !friendId ? '会話を選んでから差し込みを選んでください。' : mismatch ? '表示中のお店と違う会話のため差し込みを使えません。' : !accountId ? '会話のお店を確認できません。会話を読み直してください。' : undefined
  const canChangeNow = () => readStaffIdentity() === identity && latest.current.scope === scope && latest.current.canEdit && !latest.current.busy && Boolean(latest.current.accountId) && canEditFeature('/chats', effectiveStaffRole(readStaffIdentity()))
  const insert = (token: string) => {
    if (!canChangeNow()) return
    const field = target.current
    const source = latest.current.value
    const start = field?.selectionStart ?? source.length, end = field?.selectionEnd ?? start
    const next = source.slice(0, start) + token + source.slice(end)
    if (next.length > latest.current.maxLength) { notifyToast('差し込むと文字数の上限を超えます。本文を短くしてから選んでください。', { tone: 'error' }); return }
    latest.current.onValueChange(next)
    requestAnimationFrame(() => { if (!canChangeNow() || target.current !== field) return; field?.focus(); field?.setSelectionRange(start + token.length, start + token.length) })
  }
  return {
    ...interpolation, accountId, lockedReason, mismatch,
    canChangeNow, insert,
  }
}
