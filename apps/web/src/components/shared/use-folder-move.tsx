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
import { BULK_CHANGED_NOTICE, BULK_MISSING_REASON, pruneSelection } from './bulk-scope'
import { useBulkRunner } from './bulk-runner'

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
export function useFolderMove<T extends Item>({ accountId, canEdit, pending = false, loading = false, items, folders, resetKey, move, onChanged, permission }: {
  accountId: string | null; canEdit: boolean; items: T[]; folders: Folder[]
  /** 権限をまだ確かめている間。鍵や「閲覧のみ」を出さず、押せないだけにする。 */
  pending?: boolean
  /** 一覧を読み込んでいる間。窓を開いても送らず、実行中なら読み終わるのを待つ。 */
  loading?: boolean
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
  const [error, setError] = useState('')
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
  const selectedRef = useRef(selected)
  selectedRef.current = selected
  const fromSelectionRef = useRef(fromSelection)
  fromSelectionRef.current = fromSelection
  const onChangedRef = useRef(onChanged)
  onChangedRef.current = onChanged
  /*
    書き込みは共通の実行の仕組みを通す。権限を指定した一覧は、権限が無くなっても窓と選択を残して
    「権限が変わったため」と失敗で返す（下の write）。指定の無い一覧は権限が無くなったら止める。
  */
  const runner = useBulkRunner<T>({
    getId: (item) => item.id,
    live: items,
    scope: `${accountId ?? ''}|${resetKey}`,
    allowed: !pending && (permission ? true : canEdit),
    loading,
  })
  const open = (rows: T[], viaSelection: boolean) => {
    if (runner.busy || !rows.length || pending) return
    if (permission ? !canWriteNow() : !canEdit) {
      if (permission) notifyToast(new FolderMovePermissionError().message, { tone: 'error' })
      return
    }
    setTargetIds(rows.map((row) => row.id)); setFromSelection(viaSelection); setRetrying(false); setError('')
  }
  /* 対象は開いた時の ID のうち今も一覧にある物。一括なら選ばれている物だけ（読み直しで外れた行には送らない）。 */
  const targetIdsRef = useRef(targetIds)
  targetIdsRef.current = targetIds
  const applies = (item: T) => targetIdsRef.current.includes(item.id) && (!fromSelectionRef.current || selectedRef.current.has(item.id))
  const perform = async (id: string) => {
    if (!accountId || runner.blocked) return
    if (permission ? !canWriteNow() : !canEdit) {
      if (permission) setError(new FolderMovePermissionError().message)
      return
    }
    /* 実行の直前に、今の一覧に見えていて（一括なら選ばれていて）対象になれる物と照らす。 */
    const now = runner.verify(targetIds, { applies })
    if (!now.same && !retrying) {
      setTargetIds(now.ids)
      setError(now.ids.length ? BULK_CHANGED_NOTICE : `選んだ物は${BULK_MISSING_REASON}。閉じて選び直してください。`)
      return
    }
    const startedAccount = accountId
    setError('')
    let permissionLost = false
    const out = await runner.each(targetIds, async (target) => {
      if (permissionLost || (permission && !canWriteNow())) { permissionLost = true; throw new FolderMovePermissionError() }
      try { await move(target, id === UNFILED ? null : id) }
      catch (caught) { if (permission && caught instanceof FolderMovePermissionError) permissionLost = true; throw caught }
    }, { applies })
    if (!out) return
    if (out.interrupted) {
      /* 店が変わった時は前の店の一覧を読み直さない。条件・権限が変わった時は今の一覧を読み直す。 */
      if (account.current === startedAccount) { try { await onChangedRef.current() } catch { /* 読み直しの失敗は一覧の側が出す */ } }
      return
    }
    const failed = out.failed.map(({ row }) => row)
    const cause = out.failed.at(-1)?.cause
    const lostPermission = out.failed.find(({ cause: reason }) => reason instanceof FolderMovePermissionError)?.cause
    const missingNote = out.missing.length ? `${formatNumber(out.missing.length)}件は${BULK_MISSING_REASON}（送っていません）。` : ''
    const done = out.succeeded.length
    setTargetIds(failed.map((item) => item.id))
    setFromSelection(true)
    setRetrying(true)
    setSelected(new Set(failed.map((item) => item.id)))
    if (!failed.length && missingNote) notifyToast(missingNote, { tone: 'info' })
    const reason = lostPermission ?? cause
    if (failed.length) setError(`${missingNote}${formatNumber(failed.length)}件を移せませんでした。${reason instanceof FolderMovePermissionError ? describeApiFailure(reason, 'フォルダへの移動') : reason instanceof ApiError && reason.status === 409 ? '別の人が先に変更しました。一覧を読み直してください。' : '一覧とフォルダを読み直してお試しください。'}`)
    if (done) notifyToast(`${done}件をフォルダへ移しました`)
    try { await onChanged() } catch { if (account.current === startedAccount) setError('移動後の一覧を読み直せませんでした。再読み込みしてください。') }
  }
  const busy = runner.busy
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
      {showControls ? <BulkBar runner={runner} count={selected.size} onClear={() => setSelected(new Set())}>
        <Button variant="secondary" lockedReason={permission?.lockedReason} disabled={busy || Boolean(permission && !canWriteNow())} onClick={() => open(items.filter((item) => selected.has(item.id)), true)}>フォルダへ移す</Button>
      </BulkBar> : null}
      {showControls && targetIds.length ? <EntityPickerDialog title="移すフォルダを選ぶ" confirmLabel="フォルダへ移す" items={[{ id: UNFILED, name: '未分類' }, ...folders.map((folder) => ({ id: folder.id, name: folder.name }))]} error={error} busy={busy} confirmLockedReason={permission?.lockedReason} confirmDisabled={Boolean(permission && !canWriteNow())} onConfirm={(id) => void perform(id)} onCancel={() => { if (!runner.busy) setTargetIds([]) }} /> : null}
    </>,
  }
}
