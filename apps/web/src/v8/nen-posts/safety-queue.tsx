'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { ShieldCheck } from 'lucide-react'
import Button from '@/components/shared/button'
import { DetailContent, DetailField, DetailFields, DetailSection } from '@/components/shared/detail-content'
import Drawer from '@/components/shared/drawer'
import Notice from '@/components/shared/notice'
import StatusBadge from '@/components/shared/status-badge'
import { ApiError, api, type PhotoSafetyQueueItem } from '@/lib/api'
import { formatDateTime, formatNumber } from '@/lib/format'
import PhotoSafetyDrawer, { SAFETY_PERMISSION_REASON } from './safety-drawer'
import { SAFETY_STATUS_TONE, safetyNeedsAction, safetyStatusLabel } from './safety-model'

/** 1回に読む件数（API の上限）。 */
export const SAFETY_QUEUE_PAGE = 100
/** 読みに行く回数の上限。これを超える分は「多すぎて全部は出せません」と出す。 */
export const SAFETY_QUEUE_MAX_PAGES = 10

type QueueState =
  | { kind: 'idle' }
  | { kind: 'loading'; accountId: string }
  | { kind: 'ready'; accountId: string; items: PhotoSafetyQueueItem[]; truncated: boolean }
  | { kind: 'forbidden'; accountId: string }
  | { kind: 'error'; accountId: string }

/** 1行の名前。ペット名が無ければ写真の受付日、それも無ければIDの頭で見分ける。 */
export function safetyQueueLabel(item: PhotoSafetyQueueItem): string {
  if (item.petName) return item.petName
  if (item.createdAt) return `${formatDateTime(item.createdAt)} の写真`
  return `写真 ${item.id.slice(0, 8)}`
}

/**
 * 審査の画面の「安全確認が要る写真」の入口。
 * 帯 → 一覧の右パネル → 1枚の判断の右パネル の順に開く。
 * 判断できない人には一覧を読まず、帯に理由と灰色のボタンだけを出す。
 */
export default function PhotoSafetyQueue({ accountId, canDecide, bandClassName, inFlightPhotoOps: externalPhotoOps }: { accountId: string | null; canDecide: boolean | null; /** 帯を出すときだけ付ける外側の余白（画面の型の行）。 */ bandClassName?: string; inFlightPhotoOps?: Set<string> }) {
  const [state, setState] = useState<QueueState>({ kind: 'idle' })
  const [listOpen, setListOpen] = useState<string | null>(null)
  const [selected, setSelected] = useState<{ accountId: string; item: PhotoSafetyQueueItem } | null>(null)
  const generation = useRef(0)
  const localPhotoOpsRef = useRef(new Set<string>())
  const inFlightPhotoOps = externalPhotoOps ?? localPhotoOpsRef.current

  const load = useCallback(async () => {
    const ticket = ++generation.current
    if (!accountId || canDecide !== true) { setState({ kind: 'idle' }); return }
    // 読み直しの間も、同じ店の読み済みの一覧は残す（開いている右パネルを閉じない）。
    setState(previous => previous.kind === 'ready' && previous.accountId === accountId ? previous : { kind: 'loading', accountId })
    try {
      const items: PhotoSafetyQueueItem[] = []
      let truncated = true
      // 判断済みが未確認の写真より先に来ることがあるので、最後まで読んでから数える。
      for (let page = 0; page < SAFETY_QUEUE_MAX_PAGES; page += 1) {
        const response = await api.nenMembers.photoSafetyQueue(accountId, { limit: SAFETY_QUEUE_PAGE, offset: page * SAFETY_QUEUE_PAGE })
        if (ticket !== generation.current) return
        const rows = response.success ? response.data?.items : undefined
        if (!Array.isArray(rows)) { setState({ kind: 'error', accountId }); return }
        items.push(...rows)
        if (rows.length < SAFETY_QUEUE_PAGE) { truncated = false; break }
      }
      setState({ kind: 'ready', accountId, items, truncated })
    } catch (error) {
      if (ticket !== generation.current) return
      setState(error instanceof ApiError && error.status === 403 ? { kind: 'forbidden', accountId } : { kind: 'error', accountId })
    }
  }, [accountId, canDecide])

  useEffect(() => { void load() }, [load])
  // 店を切り替えたら、開いていた一覧・右パネル・選んだ写真を消す（A→B→A と戻っても自動では開き直さない）。
  useEffect(() => { setListOpen(null); setSelected(null) }, [accountId])

  // 一覧・選んだ写真は店に結びつける。店を切り替えた直後の最初の描画から、前の店の分は出さない。
  const current = state.kind !== 'idle' && state.accountId === accountId ? state : null
  const selectedItem = selected && selected.accountId === accountId ? selected.item : null
  const listShown = listOpen !== null && listOpen === accountId

  const locked = <div className={bandClassName}><Notice tone="info" data-photo-safety-band="locked"
    action={<Button type="button" variant="secondary" size="compact" lockedReason={SAFETY_PERMISSION_REASON}>安全確認の一覧を開く</Button>}>
    安全確認が要る写真は、オーナーと掲載の管理者だけが見られます。
  </Notice></div>
  if (canDecide === false || current?.kind === 'forbidden') return locked
  if (current?.kind === 'error') {
    return <div className={bandClassName}><Notice tone="warn" role="alert" data-photo-safety-band="error"
      action={<Button type="button" variant="secondary" size="compact" busyLabel="読み込んでいます…" widthReserve="idle" onClick={() => load()}>読み直す</Button>}>
      安全確認が要る写真を読み込めませんでした。
    </Notice></div>
  }
  if (current?.kind !== 'ready' || !accountId) return null
  const items = current.items
  const needingItems = items.filter(item => safetyNeedsAction(item.status))
  const needing = needingItems.length
  const waiting = items.filter(item => item.status === 'ready').length
  const more = current.truncated ? '以上' : ''
  // 判断済み（掲載してよい・掲載しない・隔離）は要対応と分け、下の「確認が済んだ写真」にまとめる。
  const decided = items.filter(item => !safetyNeedsAction(item.status))
  return <>
    {/* 判断が要る写真が無ければ帯は出さない。右パネルは判断のあとも開いたまま残す。 */}
    {needing > 0 || current.truncated ? <div className={bandClassName}><Notice tone="warn" data-photo-safety-band="count"
      action={<Button type="button" variant="secondary" size="compact" onClick={() => setListOpen(accountId)}>確認する</Button>}>
      安全確認が要る写真 {formatNumber(needing)}枚{more}{waiting > 0 ? `（判断待ち ${formatNumber(waiting)}枚${more}）` : ''}。確かめ終わるまで、どこにも出ません。
      {current.truncated ? `多すぎて全部は出せません。先頭の${formatNumber(SAFETY_QUEUE_PAGE * SAFETY_QUEUE_MAX_PAGES)}枚を数えています。` : ''}
    </Notice></div> : null}
    <Drawer open={listShown && !selectedItem} title="安全確認が要る写真" headerIcon={<ShieldCheck />}
      description={current.truncated ? `多すぎて全部は出せません。先頭の${formatNumber(SAFETY_QUEUE_PAGE * SAFETY_QUEUE_MAX_PAGES)}枚を並べています。` : '判断待ちの写真から順に並んでいます。'} onClose={() => setListOpen(null)}>
      <DetailContent>
        <DetailSection title={`要対応 ${formatNumber(needing)}枚${more}`}>
          <SafetyRows items={needingItems} action="判断する" onOpen={item => setSelected({ accountId, item })} />
        </DetailSection>
        {decided.length > 0 ? <DetailSection title="確認が済んだ写真">
          <SafetyRows items={decided} action="履歴を見る" onOpen={item => setSelected({ accountId, item })} />
        </DetailSection> : null}
      </DetailContent>
    </Drawer>
    <PhotoSafetyDrawer open={Boolean(selectedItem)} photoId={selectedItem?.id ?? null} accountId={accountId}
      photoLabel={selectedItem ? safetyQueueLabel(selectedItem) : undefined} scanStatus={selectedItem?.scanStatus} canDecide={canDecide}
      inFlightPhotoOps={inFlightPhotoOps}
      onClose={() => setSelected(null)} onChanged={() => void load()} />
  </>
}

function SafetyRows({ items, action, onOpen }: { items: PhotoSafetyQueueItem[]; action: string; onOpen: (item: PhotoSafetyQueueItem) => void }) {
  return <DetailFields>
    {items.map(item => <DetailField key={item.id} label={safetyQueueLabel(item)}>
      <StatusBadge tone={SAFETY_STATUS_TONE[item.status] ?? 'neutral'}>{safetyStatusLabel(item.status, { checking: item.checking, scanStatus: item.scanStatus })}</StatusBadge>
      {' '}<Button type="button" variant="text" size="compact" onClick={() => onOpen(item)}>{action}</Button>
    </DetailField>)}
  </DetailFields>
}
