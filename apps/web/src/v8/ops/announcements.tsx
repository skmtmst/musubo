'use client'
import { knownValue } from '@/lib/known-value'

import { Pencil, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { api, type OpsAnnouncement } from '@/lib/api'
import { opsCall } from '@/components/ops/ops-ui'
import { describeApiFailure, isForbiddenOrRateLimited } from '@/components/shared/api-error-message'
import Button from '@/components/shared/button'
import ConfirmDialog from '@/components/shared/confirm-dialog'
import OperationTargetSummary from '@/components/shared/operation-target-summary'
import ListState from '@/components/shared/list-state'
import { RowMenu } from '@/components/shared/row-actions'
import type { ActionMenuItem } from '@/components/shared/action-menu'
import StatusBadge, { type StatusBadgeTone } from '@/components/shared/status-badge'
import { ListPage } from '@/components/templates'
import { DataTable, TableHeadRow, Th, Tr, Td, NameCell } from '@/components/shared/table'
import TruncatedText from '@/components/shared/truncated-text'
import { OPS_READONLY_LOCK_REASON, useOpsReadOnlyState } from './use-ops-read-only'
import { SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import Notice from '@/components/shared/notice'
import { formatDate as polishFormatDate, formatDateTime, formatNumber } from '@/lib/format'
import { emptyValue } from '@/components/shared/empty-value'

/**
 * 運営のお知らせ配信 V8（一覧）。
 *
 * 作る欄は別の画面（/ops/announcements/new）に分け、ここは一覧だけ。
 * 右上の［お知らせを作る］→作る画面（下の帯に［下書きを保存］［今すぐ送る］）。
 * 下書き・予約は行の「…」から編集・削除、送ったものは中身を写して新しく作る。
 * 閲覧のみの運営メンバーには、作るボタンも行の「…」も押せない形＋理由で出す。
 * 役割が分かるまでは理由なしの押せない形にする。
 */

const STATUS_TONE: Record<OpsAnnouncement['status'], StatusBadgeTone> = { draft: 'neutral', scheduled: 'info', sending: 'warning', sent: 'success', failed: 'danger' }
export const announcementTone = (status: string) => knownValue(STATUS_TONE, status, 'neutral')

/** 一覧の小さい日時（9/18 10:00）。 */
function shortDateTime(value: string | null): string {
  return polishFormatDate(value, { style: 'list', fallback: '—' })
}

function isValidCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function ratioText(numerator: unknown, denominator: unknown): string {
  if (!isValidCount(numerator) || !isValidCount(denominator)) return emptyValue('unknown')
  return `${formatNumber(numerator)}/${formatNumber(denominator)}`
}

function loadDescription(err: unknown): string | undefined {
  if (isForbiddenOrRateLimited(err)) return undefined
  if (err instanceof TypeError) return '通信できませんでした。ネットワークを確認してもう一度お試しください'
  return describeApiFailure(err, '読み込み', { scope: 'hq' })
}

/** 行の「…」の中身。閲覧のみは押せない形＋理由、役割が分かるまでは理由なしの押せない形。 */
function rowItems(a: OpsAnnouncement, access: 'unknown' | 'readonly' | 'writer', busy: boolean, onRemove: () => void): ActionMenuItem[] {
  if (a.status === 'sending') return []
  const items: ActionMenuItem[] = a.status === 'draft' || a.status === 'scheduled'
    ? [
        { id: 'edit', label: '編集する', icon: <Pencil size={16} aria-hidden="true" />, disabled: busy, href: `/ops/announcements/new?id=${encodeURIComponent(a.id)}` },
        { id: 'remove', label: '削除する', tone: 'danger', icon: <Trash2 size={16} aria-hidden="true" />, disabled: busy, onSelect: onRemove },
      ]
    : [{ id: 'edit', label: '編集する', description: '送ったものは変えず、中身を写して新しく作ります', icon: <Pencil size={16} aria-hidden="true" />, disabled: busy, href: `/ops/announcements/new?copy=${encodeURIComponent(a.id)}` }]
  if (access === 'readonly') return items.map(({ href: _href, onSelect: _onSelect, ...item }) => ({ ...item, disabled: false, lockedReason: OPS_READONLY_LOCK_REASON }))
  if (access === 'unknown') return items.map((item) => ({ ...item, disabled: true }))
  return items
}

export default function OpsAnnouncementsV8() {
  const saveErrors = useSaveFormErrors()

  const [rows, setRows] = useState<OpsAnnouncement[]>([])
  const [loaded, setLoaded] = useState(false)
  const [linked, setLinked] = useState<{ linked: number; total: number } | null>(null)
  const [busy, setBusy] = useState(false)
  const [loadError, setLoadError] = useState<unknown>(null)
  const [actionError, setActionError] = useState('')
  const [deleting, setDeleting] = useState<OpsAnnouncement | null>(null)
  const loadGenRef = useRef(0)
  const busyRef = useRef(false)
  const access = useOpsReadOnlyState()
  const load = useCallback(async () => {
    const gen = ++loadGenRef.current
    setLoadError(null)
    try {
      const res = await api.ops.announcements.list()
      if (gen !== loadGenRef.current) return
      if (!res.success || !Array.isArray(res.data)) { setLoadError(new Error((!res.success && res.error) || '読み込めませんでした')); return }
      setRows(res.data)
      setLinked(res.linked)
    } catch (caught) {
      if (gen !== loadGenRef.current) return
      const fieldFailure = saveErrors.capture(caught)
      { if (!fieldFailure)
      setLoadError(caught) }
    } finally {
      if (gen === loadGenRef.current) setLoaded(true)
    }
  }, [saveErrors])

  useEffect(() => { void load(); return () => { loadGenRef.current += 1 } }, [load])

  const remove = async () => {
    if (busyRef.current || access !== 'writer' || !deleting || !rows.some(row => row.id === deleting.id && row.updatedAt === deleting.updatedAt)) return
    busyRef.current = true
    setBusy(true)
    try {
      const res = await opsCall(api.ops.announcements.remove(deleting.id))
      if (!res.success) { setActionError(res.error || '削除できませんでした'); return }
      setDeleting(null)
      setActionError('')
      await load()
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  return (
    <SaveErrorScope errors={saveErrors}><ListPage boardId="tQ2MJ"
      title="お知らせ"
      help={<>
        <p className="text-caption">契約先へ、画面のお知らせ・メール・契約者専用LINE でお知らせを送ります。</p>
        <p className="text-caption">
          下書き・予約は削除できます。配信済みのものは削除できません。
          {linked ? (isValidCount(linked.linked) && isValidCount(linked.total) ? `契約者専用LINEの登録 ${formatNumber(linked.linked)} 人 / ${formatNumber(linked.total)} 人` : '契約者専用LINEの登録状況を確認できません') : '登録状況を読み込んでいます'}
        </p>
      </>}
      actions={access === 'unknown' ? <Button variant="primary" disabled>お知らせを作る</Button> : <Button variant="primary" href="/ops/announcements/new" lockedReason={access === 'readonly' ? OPS_READONLY_LOCK_REASON : undefined}>お知らせを作る</Button>}
      overlays={(
      <ConfirmDialog
        open={deleting !== null}
        title={deleting ? `「${deleting.subject}」を削除しますか？` : ''}
        description="下書き・予約を削除します。配信済みのものは削除できません。"
        confirmLabel="削除する"
        destructive
        busy={busy}
        error={actionError}
        onConfirm={() => remove()}
        onCancel={() => { if (!busy) { setActionError(''); setDeleting(null) } }}
      ><OperationTargetSummary accounts={[{ id: '', name: '不明' }]} externalTarget={{ label: 'お知らせ 1件', name: deleting?.subject }} /></ConfirmDialog>
      )}
    >
      {actionError && !deleting ? <Notice tone="danger">{actionError}</Notice> : null}
      {!loaded ? <ListState permissionScope="hq" kind="loading" title="読み込んでいます" />
        : loadError ? <ListState permissionScope="hq" kind="error" title="お知らせを表示できませんでした" description={loadDescription(loadError)} error={loadError ?? undefined} onRetry={() => load()} />
        : rows.length === 0 ? <ListState permissionScope="hq" kind="empty" title="まだお知らせはありません" description="右上の「お知らせを作る」から作ると、ここに並びます。" />
        : <DataTable label="配信済み・予約・下書き" columnSizing="content">
          <thead><TableHeadRow><Th grow>件名</Th><Th>宛先</Th><Th>状態</Th><Th align="right">画面で既読</Th><Th align="right">LINE送達</Th><Th>操作</Th></TableHeadRow></thead>
          <tbody>{rows.map(a => <Tr key={a.id} data-row-id={a.id}>
            <NameCell grow name={<TruncatedText value={a.subject} fullText={`${a.subject}・${a.channelLabels.length ? `${a.channelLabels.join('・')} ` : ''}${formatDateTime(a.sentAt ?? a.publishAt)}${a.lastError ? `・${a.lastError}` : ''}`} />} description={`${shortDateTime(a.sentAt ?? a.publishAt)}${a.status === 'scheduled' ? ' 予約' : ''}${a.channelLabels.length ? `・${a.channelLabels.join('・')}` : ''}${a.lastError ? `・${a.lastError}` : ''}`} />
            <Td title={a.audienceLabel}><TruncatedText value={a.audienceKind === 'all' ? 'すべて' : a.audienceLabel} /></Td>
            <Td><StatusBadge tone={announcementTone(a.status)}>{a.statusLabel}</StatusBadge></Td>
            <Td align="right">{a.channels.includes('screen') && a.status === 'sent' ? ratioText(a.screenRead, a.screenTotal) : emptyValue('unknown')}</Td>
            <Td align="right">{a.channels.includes('line') && a.status === 'sent' ? ratioText(a.lineSent, a.recipientsTotal) : emptyValue('unknown')}</Td>
            <Td><RowMenu label={`「${a.subject}」の操作`} size="row" items={rowItems(a, access, busy, () => { setActionError(''); setDeleting(a) })} /></Td>
          </Tr>)}</tbody>
        </DataTable>}
    </ListPage></SaveErrorScope>
  )
}
