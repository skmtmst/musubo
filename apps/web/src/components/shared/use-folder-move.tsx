'use client'
import { describeApiFailure } from '@/components/shared/api-error-message'

import { useEffect, useRef, useState } from 'react'
import type { Folder } from '@line-crm/shared'
import { ApiError } from '@/lib/api'
import BulkBar from './bulk-bar'
import Button from './button'
import Checkbox from './checkbox'
import type { ListLeadHeadSelection, ListLeadSelection } from './list-lead'
import { EntityPickerDialog } from './entity-picker'
import { notifyToast } from './toast'
import { formatNumber } from '@/lib/format'
import { BULK_CHANGED_NOTICE, BULK_MISSING_REASON, bulkStoppedMessage, pruneSelection } from './bulk-scope'

type Item = { id: string; name: string }
const UNFILED = '__unfiled__'

/** 本人・権限の変化による中断だけを、一般の通信失敗と分けて伝える。 */
export class FolderMovePermissionError extends Error {
  constructor() { super('権限が変わったため、フォルダへの移動を中止しました。'); this.name = 'FolderMovePermissionError' }
}

type PermissionControls = {
  lockedReason?: string
  /** 理由の有無ではなく、実行直前の現在の許可を判定する。 */
  canWriteNow: () => boolean
}

/** 行とまとめ操作は同じ選ぶ窓。失敗した行だけ残し、成功した行は再送しない。 */
export function useFolderMove<T extends Item>({ accountId, canEdit, pending = false, items, folders, resetKey, move, onChanged, permission }: {
  accountId: string | null; canEdit: boolean; items: T[]; folders: Folder[]
  /** 権限をまだ確かめている間。鍵や「閲覧のみ」を出さず、押せないだけにする。 */
  pending?: boolean
  /** 絞り込み・検索・ページ・フォルダなど、見えている行の範囲を決める値をつないだ文字。変わると選択と窓を外す。 */
  resetKey: string
  move: (item: T, folderId: string | null) => Promise<void>
  onChanged: () => void | Promise<void>
  /** 指定時だけ、権限が無くても同じ選択欄と開いた候補を残す。未指定は従来どおり。 */
  permission?: PermissionControls
}) {
  const [selected, setSelected] = useState<Set<string>>(new Set())
  /* 窓を開いた時の対象を ID で固定する。送る時は今の一覧の最新の行で照らす。 */
  const [targetIds, setTargetIds] = useState<string[]>([])
  const [fromSelection, setFromSelection] = useState(false)
  const [retrying, setRetrying] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const lock = useRef(false)
  const account = useRef(accountId)
  account.current = accountId
  const currentPermission = useRef(permission)
  const currentCanEdit = useRef(canEdit)
  currentPermission.current = permission
  currentCanEdit.current = canEdit
  const canWriteNow = () => currentCanEdit.current && (currentPermission.current?.canWriteNow() ?? true)
  const showControls = canEdit || Boolean(permission)
  const resetOnPermission = permission ? undefined : canEdit
  useEffect(() => { setSelected(new Set()); setTargetIds([]); setError('') }, [accountId, resetKey, resetOnPermission])
  const itemsKey = items.map((item) => item.id).join('\u0000')
  /* 一覧から消えた行の選択は外す。戻ってきても選ばれていない。 */
  useEffect(() => { setSelected((old) => pruneSelection(old, itemsKey ? itemsKey.split('\u0000') : [])) }, [itemsKey])
  const itemsRef = useRef(items)
  itemsRef.current = items
  const selectedRef = useRef(selected)
  selectedRef.current = selected
  const scopeRef = useRef('')
  scopeRef.current = `${accountId ?? ''}|${resetKey}`
  const onChangedRef = useRef(onChanged)
  onChangedRef.current = onChanged
  const open = (rows: T[], viaSelection: boolean) => {
    if (lock.current || !rows.length || pending) return
    if (permission ? !canWriteNow() : !canEdit) {
      if (permission) notifyToast(new FolderMovePermissionError().message, { tone: 'error' })
      return
    }
    setTargetIds(rows.map((row) => row.id)); setFromSelection(viaSelection); setRetrying(false); setError('')
  }
  const perform = async (id: string) => {
    if (!accountId || lock.current) return
    if (permission ? !canWriteNow() : !canEdit) {
      if (permission) setError(new FolderMovePermissionError().message)
      return
    }
    /* 実行の直前に、今の一覧に見えていて（一括なら選ばれていて）対象になれる物と照らす。 */
    const byId = new Map(itemsRef.current.map((item) => [item.id, item]))
    const present = targetIds.filter((targetId) => byId.has(targetId) && (!fromSelection || selectedRef.current.has(targetId)))
    let missingNote = ''
    if (present.length !== targetIds.length) {
      if (!retrying) {
        setTargetIds(present)
        setError(present.length ? BULK_CHANGED_NOTICE : `選んだ物は${BULK_MISSING_REASON}。閉じて選び直してください。`)
        return
      }
      missingNote = `${formatNumber(targetIds.length - present.length)}件は${BULK_MISSING_REASON}（送っていません）。`
    }
    const queue = present.map((targetId) => byId.get(targetId)!)
    const startedAccount = accountId
    const startedScope = scopeRef.current
    lock.current = true; setBusy(true); setError('')
    const failed: T[] = []
    let done = 0
    let cause: unknown
    let stopped = false
    try {
      for (const [index, target] of queue.entries()) {
        if (account.current !== startedAccount) return
        if (scopeRef.current !== startedScope) { stopped = true; failed.push(...queue.slice(index)); break }
        if (permission && !canWriteNow()) { failed.push(...queue.slice(index)); cause = new FolderMovePermissionError(); break }
        try { await move(target, id === UNFILED ? null : id); done += 1 }
        catch (caught) {
          failed.push(target); cause = caught
          if (permission && caught instanceof FolderMovePermissionError) { failed.push(...queue.slice(index + 1)); break }
        }
      }
      if (account.current !== startedAccount) return
      if (stopped || scopeRef.current !== startedScope) {
        /* 条件が変わった：送った分を伝え、今の一覧を読み直す。窓と選択は条件の変化で外れている。 */
        notifyToast(bulkStoppedMessage(done, queue.length - done), { tone: 'info' })
        await onChangedRef.current()
        return
      }
      setTargetIds(failed.map((item) => item.id))
      setFromSelection(true)
      setRetrying(true)
      setSelected(new Set(failed.map((item) => item.id)))
      if (!failed.length && missingNote) notifyToast(missingNote, { tone: 'info' })
      if (failed.length) setError(`${missingNote}${failed.length ? `${formatNumber(failed.length)}件を移せませんでした。${cause instanceof FolderMovePermissionError ? describeApiFailure(cause, 'フォルダへの移動') : cause instanceof ApiError && cause.status === 409 ? '別の人が先に変更しました。一覧を読み直してください。' : '一覧とフォルダを読み直してお試しください。'}` : ''}`)
      if (done) notifyToast(`${done}件をフォルダへ移しました`)
      await onChanged()
    } catch {
      if (account.current === startedAccount) setError('移動後の一覧を読み直せませんでした。再読み込みしてください。')
    } finally { lock.current = false; setBusy(false) }
  }
  /* 一覧の左はし（ListLeadTh・ListLeadCell）に渡す形。閲覧のみの人は四角を灰色にして理由を出す。 */
  /* 権限がまだ確かめられていない間（理由なし）は、印を出さず普通に押せないだけにする。 */
  const leadBlocked = pending || !showControls || Boolean(permission && !canWriteNow())
  const leadReason = !leadBlocked || pending ? null : permission ? permission.lockedReason ?? null : '閲覧のみのため選べません'
  const leadPending = leadBlocked && !leadReason
  const toggleOne = (item: T, next: boolean) => { if (!busy && !pending && (!permission || canWriteNow())) setSelected((old) => { const value = new Set(old); if (next) value.add(item.id); else value.delete(item.id); return value }) }
  const togglePage = (next: boolean) => { if (!busy && !pending && (!permission || canWriteNow())) setSelected(next ? new Set(items.map((item) => item.id)) : new Set()) }
  return {
    leadSelection: (item: T): ListLeadSelection => ({ label: `${item.name}を選ぶ`, checked: selected.has(item.id), onCheckedChange: (next) => toggleOne(item, next), unavailableReason: leadReason, disabled: busy || leadPending }),
    pageLeadSelection: { label: 'このページを全部選ぶ', resetKey: `${accountId ?? ''}|${resetKey}`, checked: items.length > 0 && items.every((item) => selected.has(item.id)), indeterminate: selected.size > 0 && selected.size < items.length, onCheckedChange: togglePage, unavailableReason: leadReason, disabled: busy || leadPending || items.length === 0 } satisfies ListLeadHeadSelection,
    isSelected: (id: string) => showControls && selected.has(id),
    open: (item: T) => open([item], false),
    checkbox: (item: T) => showControls ? <Checkbox aria-label={`${item.name}を選ぶ`} checked={selected.has(item.id)} lockedReason={permission?.lockedReason} disabled={busy || Boolean(permission && !canWriteNow())} onClick={(event) => event.stopPropagation()} onCheckedChange={(next) => { if (!busy && (!permission || canWriteNow())) setSelected((old) => { const value = new Set(old); if (next) value.add(item.id); else value.delete(item.id); return value }) }} /> : null,
    pageCheckbox: showControls ? <Checkbox aria-label="このページを全部選ぶ" lockedReason={permission?.lockedReason} disabled={busy || items.length === 0 || Boolean(permission && !canWriteNow())} checked={items.length > 0 && items.every((item) => selected.has(item.id))} indeterminate={selected.size > 0 && selected.size < items.length} onCheckedChange={(next) => { if (!busy && (!permission || canWriteNow())) setSelected(next ? new Set(items.map((item) => item.id)) : new Set()) }} /> : null,
    overlays: <>
      {showControls ? <BulkBar count={selected.size} onClear={() => setSelected(new Set())}>
        <Button variant="secondary" lockedReason={permission?.lockedReason} disabled={busy || Boolean(permission && !canWriteNow())} onClick={() => open(items.filter((item) => selected.has(item.id)), true)}>フォルダへ移す</Button>
      </BulkBar> : null}
      {showControls && targetIds.length ? <EntityPickerDialog title="移すフォルダを選ぶ" confirmLabel="フォルダへ移す" items={[{ id: UNFILED, name: '未分類' }, ...folders.map((folder) => ({ id: folder.id, name: folder.name }))]} error={error} busy={busy} confirmLockedReason={permission?.lockedReason} confirmDisabled={Boolean(permission && !canWriteNow())} onConfirm={(id) => void perform(id)} onCancel={() => { if (!lock.current) setTargetIds([]) }} /> : null}
    </>,
  }
}
