'use client'

import { notifySaved } from '@/components/shared/toast'
import FavoriteFiltersMenu, { favoriteFilterChoices } from '@/components/shared/favorite-filters-menu';

import OperationTargetSummary from '@/components/shared/operation-target-summary'

import { lockMenuItems } from '@/components/shared/permission-lock'
import { useGooglePermission } from './use-google-permission'

import { statusBadge } from './post-status'

import { requiredText } from '@/lib/form-requirement'
const FIELD_REQUIREMENTS = {
  form_title: requiredText("タイトルを入力してください。"),
  form_start: requiredText("期間のはじめの日時を入力してください。"),
  form_end: requiredText("期間のおわりの日時を入力してください。"),
  form_summary: requiredText("本文を入力してください。"),
  form_publish_at: requiredText("公開する日時を入力してください。"),
}

/** 公開する日時の欄（日本時間の `YYYY-MM-DDTHH:mm`）と、口で送る形（UTC の ISO 文字列）の行き来。 */
const JST_OFFSET_MS = 9 * 60 * 60 * 1000
function publishAtToField(value: string | null | undefined): string {
  const at = value ? Date.parse(value) : Number.NaN
  return Number.isFinite(at) ? new Date(at + JST_OFFSET_MS).toISOString().slice(0, 16) : ''
}
function publishAtFromField(value: string): string | null {
  const at = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value) ? Date.parse(`${value}:00+09:00`) : Number.NaN
  return Number.isFinite(at) ? new Date(at).toISOString() : null
}


import { useListUrlValue } from '@/components/shared/list-url-state'
import { ListToolbarEnd, ListToolbarFrame, ListToolbarRow } from '@/components/shared/list-toolbar'
import PageSizeSelect from '@/components/shared/page-size-select'
import LastChecked from '@/components/shared/last-checked'
import { usePostStatusCheck } from './use-post-status-check'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Plus, RefreshCw, Send } from 'lucide-react'
import type { InstagramConnectionStatus, MediaItem } from '@line-crm/shared'
import { api, ApiError, type MediaUploadSession } from '@/lib/api'
import type { ActionMenuItem } from '@/components/shared/action-menu'
import Card from '@/components/shared/card'
import SectionHeader from '@/components/shared/section-header'
import Button from '@/components/shared/button'
import Checkbox from '@/components/shared/checkbox'
import ConfirmDialog from '@/components/shared/confirm-dialog'
import { RowMenu } from '@/components/shared/row-actions'
import ListState from '@/components/shared/list-state'
import Notice from '@/components/shared/notice'
import Pagination from '@/components/shared/pagination'
import Select from '@/components/shared/select'
import Chip from '@/components/shared/chip'
import { Field } from '@/components/shared/form-controls'
import StatusBadge, { type StatusBadgeTone } from '@/components/shared/status-badge'
import { ActionCell, DataTable, DateCell, TableHeadRow, Td, Th, Tr } from '@/components/shared/table'
import { TextArea, TextField } from '@/components/shared/text-field'
import DateTimeField from '@/components/shared/date-time-field'
import Toggle from '@/components/shared/toggle'
import { useUnsavedGuard } from '@/lib/use-unsaved-guard'
import { UnsavedLeaveDialog } from '@/lib/unsaved-leave-dialog'
import {
  restaurantGoogleApi,
  type GoogleConnectionData,
  type GooglePost,
  type GooglePostCtaType,
  type GooglePostDraftInput,
  type GooglePostFilter,
  type GooglePostKind,
  type GooglePostListData,
} from '@/lib/restaurant-google-api'
import { errorMessage, formatShortDay, formatShortStamp, formatStampFull } from './format'
import type { GoogleNav } from './navigation-types'
import styles from './google.module.css'
import TruncatedText from '@/components/shared/truncated-text'
import { emptyValue } from '@/components/shared/empty-value'
import { SaveErrorField, SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import { formatNumber } from '@/lib/format'
import { PostImageCrop, type CropSource, type CropTarget } from './post-image-crop'
import { PostMediaPickerDialog } from './post-media-picker-dialog'
import { autoCropForInstagram, imageRatioOf } from './post-image-auto-crop'
import { POST_IMAGE_MAX, PostImageRow, type PostExtraImage, type PostRowImage } from './post-extra-images'
import MediaSlot from '@/components/shared/media-slot'
import { PostAppearance } from './post-preview'
import { useOptionalAccount } from '@/contexts/account-context'

/*
 * ★V8 Googleビジネス 投稿（一覧 ・投稿を作る ）と公開前の確認。
 * 口（一覧・状態の確認・下書きの保存・取消・削除・公開）は今の画面と同じ。
 * 端末からの画像のアップロードは、入口の page.tsx が渡す道具（mediaUpload）で行う
 * （src/v8 から @/app を読まないため）。渡されないときは登録メディアから選ぶだけ。
 */

/** 端末からのアップロードの道具（今の画面の app/contents/media-direct-upload を入口が渡す）。 */
export interface MediaUploadHelpers {
  accept: string
  validate: (file: File) => string
  extractMetadata: (file: File) => Promise<{ width?: number; height?: number; durationMs?: number; pageCount?: number; codec?: string }>
  put: (session: MediaUploadSession, file: File, onProgress: (progress: number) => void) => Promise<string>
}

export const KIND_LABELS: Record<GooglePostKind, string> = { standard: '最新情報', event: 'イベント', offer: '特典', alert: 'お知らせ' }
const FILTER_OPTIONS: Array<{ value: GooglePostFilter; label: string }> = [
  { value: 'all', label: 'すべて' },
  { value: 'scheduled', label: '予約' },
  { value: 'draft', label: '下書き' },
  { value: 'published', label: '公開済み' },
  { value: 'attention', label: '要確認' },
]
const CTA_LABELS: Record<GooglePostCtaType, string> = { book: '予約', order: '注文', shop: '購入', learn_more: '詳細', sign_up: '申し込み', call: '電話' }


/** 種類の札は全部同じ chip（種類＝灰）。 */
function KindChip({ kind }: { kind: GooglePostKind }) {
  return <Chip>{KIND_LABELS[kind]}</Chip>
}

function postWhen(post: GooglePost): string {
  if (post.status === 'published' && post.publishedAt) return `${formatShortDay(post.publishedAt)} 公開`
  if (post.status === 'scheduled' && post.publishAt) return `${formatShortStamp(post.publishAt)} 公開予定`
  if (post.status === 'draft') return '未送信'
  return formatShortStamp(post.updatedAt)
}

/*
 * Instagram 同時投稿の状態札。
 * 絵のことばは4つ（なし・送信中・済み・失敗）。送る前（出す設定だがまだ結果が無い）は札を出さない。
 * `post.instagram` が `null` のとき＝この口が同時投稿に未対応。札も操作も出さない。
 */
function instagramBadge(post: GooglePost): { label: string; tone: StatusBadgeTone; title?: string } | null {
  const ig = post.instagram
  if (!ig) return null
  if (!ig.enabled) return { label: 'Instagram なし', tone: 'neutral' }
  if (ig.status === 'sending') return { label: 'Instagram 送信中', tone: 'info' }
  if (ig.status === 'published') return { label: 'Instagram 済み', tone: 'success' }
  if (ig.status === 'failed') return { label: 'Instagram 失敗・もう一度送る', tone: 'danger', title: ig.error ?? undefined }
  return null
}

/** 確認画面の「Instagram」の行（★V8-B `U1X7T2` の決めごとをことばにしたもの）。 */
function instagramFact(ig: NonNullable<GooglePost['instagram']>): string {
  if (!ig.enabled) return '出しません'
  if (ig.status === 'sending') return '送信中'
  if (ig.status === 'published') return '出しました'
  if (ig.status === 'failed') return '出せませんでした（再送できます）'
  return ig.caption ? 'Google と同時に出します（Instagram 用の文章あり）' : 'Google と同時に出します（本文をそのまま使います）'
}

/** 送信中の Instagram を読み直す間隔と回数。3秒おきに、サーバーが失敗へ切り替える2分を少し越えるまで。 */
const INSTAGRAM_SENDING_REFRESH = { intervalMs: 3000, attempts: 42 }

/**
 * Instagram が「送信中」のあいだだけ、画面を静かに読み直す（instagram-crosspost-background.pen）。
 * 送信中が無くなるか、回数を使い切ったら止める。
 */
function useInstagramSendingRefresh(active: boolean, refresh: () => Promise<void>) {
  const refreshRef = useRef(refresh)
  refreshRef.current = refresh
  useEffect(() => {
    if (!active) return
    let count = 0
    const timer = window.setInterval(() => {
      count += 1
      if (count > INSTAGRAM_SENDING_REFRESH.attempts) { window.clearInterval(timer); return }
      void refreshRef.current()
    }, INSTAGRAM_SENDING_REFRESH.intervalMs)
    return () => window.clearInterval(timer)
  }, [active])
}

/** 投稿の一覧の見出しに置く、作るボタン。 */
export function PostCreateButton({ go }: { go: GoogleNav }) {
  const { allowed, lockedReason } = useGooglePermission()
  return <Button variant="primary" disabled={!allowed} lockedReason={lockedReason} onClick={() => { if (allowed) go({ tab: 'posts', view: 'new', kind: 'standard' }) }}><Plus aria-hidden className={styles.icon16} />投稿を作る</Button>
}

/** サーバーに残った最後の取り込みと、この画面で押した取り込みのうち、新しいほう。 */
function laterTime(a: string | null | undefined, b: string | null | undefined): string | null {
  if (!a) return b ?? null
  if (!b) return a
  return Date.parse(a) >= Date.parse(b) ? a : b
}

export function PostsBoard({ accountId, go, store, googleLocation, connection, onConnectionReloaded }: { accountId: string; go: GoogleNav; store?: { id: string; name?: string | null }; googleLocation?: string | null; connection?: { id?: string; confirmationRevision?: number; lastPostsSyncedAt?: string | null }; onConnectionReloaded?: (data: GoogleConnectionData) => void }) {
  const scope = useRef({ id: accountId, generation: 0 })
  if (scope.current.id !== accountId) scope.current = { id: accountId, generation: scope.current.generation + 1 }
  const loadedScope = useRef(-1)
  const alive = useRef(false)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const [filter, setFilter] = useListUrlValue<GooglePostFilter>('filter', 'all')
  const [kind, setKind] = useState<'all' | GooglePostKind>('all')
  const [page, setPage] = useListUrlValue('page', 1)
  const [perPage, setPerPage] = useListUrlValue('perPage', 20)
  const [data, setData] = useState<GooglePostListData | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [busyId, setBusyId] = useState<string | null>(null)
  const [confirmRemove, setConfirmRemove] = useState<GooglePost | null>(null)
  const removeTicket = useRef<object | null>(null)
  const renderedRemoveTicket = removeTicket.current
  const [removeScope, setRemoveScope] = useState<{ id: string; generation: number; store?: { id: string; name?: string | null }; googleLocation?: string | null; connectionId?: string; connectionRevision?: number } | null>(null)

  const [actionError, setActionError] = useState('')
  const [menuFor, setMenuFor] = useState<string | null>(null)
  const { allowed: canPublish, lockedReason: publishReason, canView } = useGooglePermission('manager', data?.permissions?.canPublish ?? false)
  const canPublishRef = useRef(canPublish)
  canPublishRef.current = canPublish

  useEffect(() => { if (!canView) setMenuFor(null) }, [canView])

  const loadRequestId = useRef(0)
  const load = useCallback(async () => {
    const requestId = ++loadRequestId.current
    const requestScope = scope.current.generation
    setLoading(true)
    setLoadError('')
    try {
      const result = await restaurantGoogleApi.posts(accountId, { filter, kind, page, perPage })
      if (!alive.current || requestScope !== scope.current.generation || requestId !== loadRequestId.current) return
      setData(result)
      loadedScope.current = requestScope
    } catch (err) {
      if (!alive.current || requestScope !== scope.current.generation || requestId !== loadRequestId.current) return
      setData(null)
      setLoadError(errorMessage(err, '投稿を読み込めませんでした。'))
    } finally {
      if (alive.current && requestScope === scope.current.generation && requestId === loadRequestId.current) setLoading(false)
    }
  }, [accountId, filter, kind, page, perPage])

  useEffect(() => { void load() }, [load])

  /* Instagram が送信中の投稿があるあいだは、読み込み中の表示を出さずに一覧だけ読み直す。 */
  const refreshQuietly = useCallback(async () => {
    const requestId = loadRequestId.current
    const requestScope = scope.current.generation
    try {
      const result = await restaurantGoogleApi.posts(accountId, { filter, kind, page, perPage })
      if (!alive.current || requestScope !== scope.current.generation || requestId !== loadRequestId.current) return
      setData(result)
    } catch { /* 次の読み直しに任せる */ }
  }, [accountId, filter, kind, page, perPage])
  useInstagramSendingRefresh(Boolean(data?.posts.some(item => item.instagram?.status === 'sending')), refreshQuietly)

  const { sync, syncing, syncError, lastChecked, canSync, lockedReason } = usePostStatusCheck(accountId, load)

  const cancelDraft = async (post: GooglePost) => {
    if (!canSync || busyId) return
    setBusyId(post.id)
    setActionError('')
    try {
      await restaurantGoogleApi.cancelPost(accountId, post.id)
      await load()
    } catch (err) {
      setActionError(errorMessage(err, '取り消せませんでした。'))
    } finally {
      setBusyId(null)
    }
  }

  const unschedule = async (post: GooglePost) => {
    if (!canPublish || busyId) return
    setBusyId(post.id)
    setActionError('')
    try {
      await restaurantGoogleApi.unschedulePost(accountId, post.id)
      await load()
    } catch (err) {
      setActionError(errorMessage(err, '予約を取り消せませんでした。'))
    } finally {
      setBusyId(null)
    }
  }

  const removePost = async () => {
    if (!canPublish || busyId || !confirmRemove) return
    const requestScope = scope.current
    const requestTicket = removeTicket.current
    setBusyId(confirmRemove.id)
    setActionError('')
    try {
      if (!Number.isSafeInteger(confirmRemove.confirmationRevision) || !Number.isSafeInteger(removeScope?.connectionRevision) || !removeScope?.connectionId) throw new Error('確認した版がありません')
      await restaurantGoogleApi.removePost(accountId, confirmRemove.id, { expectedPostRevision: confirmRemove.confirmationRevision!, expectedConnectionRevision: removeScope.connectionRevision!, expectedConnectionId: removeScope.connectionId })
      if (!alive.current || requestScope !== scope.current || requestTicket !== removeTicket.current) return false
      removeTicket.current = null

      setConfirmRemove(null)
      await load()
      return true
    } catch (err) {
      if (!alive.current || requestScope !== scope.current || requestTicket !== removeTicket.current) return false
      setActionError(errorMessage(err, '削除できませんでした。'))
      if (err instanceof ApiError && err.status === 409) {
        const generation = scope.current.generation
        try {
          const [latestPosts, latestConnection] = await Promise.all([
            restaurantGoogleApi.posts(accountId, { filter, kind, page, perPage }),
            restaurantGoogleApi.connection(accountId),
          ])
          if (!alive.current || generation !== scope.current.generation) return false
          const latest = latestConnection.connection?.id && Number.isSafeInteger(latestConnection.connection.confirmationRevision)
            ? latestPosts.posts.find(item => item.id === confirmRemove.id && item.status === 'published') : undefined
          onConnectionReloaded?.(latestConnection)
          setData(latestPosts)
          setConfirmRemove(latest ?? null)
          setRemoveScope(previous => previous && latest ? { ...previous, googleLocation: latestConnection.connection?.locationTitle,
            connectionId: latestConnection.connection?.id, connectionRevision: latestConnection.connection?.confirmationRevision } : null)
        } catch { if (alive.current && generation === scope.current.generation) setConfirmRemove(null) }
      }
      return false
    } finally {
      setBusyId(null)
    }
  }

  /** Instagram だけをもう一度送る。Google の公開はそのまま残る（★V8-B `HEEN9`）。 */
  const retryInstagram = async (post: GooglePost) => {
    if (!canPublish || busyId) return
    setBusyId(post.id)
    setActionError('')
    try {
      await restaurantGoogleApi.retryInstagram(accountId, post.id)
      await load()
    } catch (err) {
      setActionError(errorMessage(err, 'Instagram へ送れませんでした。'))
    } finally {
      setBusyId(null)
    }
  }

  const menuItems = (post: GooglePost): ActionMenuItem[] => {
    const actionable = post.status === 'draft' || post.status === 'rejected' || post.status === 'failed'
    const items: ActionMenuItem[] = [
      { id: 'open', label: '中身を見る', onSelect: () => { if (canView) go({ tab: 'posts', view: 'edit', id: post.id }) } },
    ]
    if (actionable) items.push({ id: 'edit', label: '編集', disabled: !canSync, onSelect: () => { if (canSync) go({ tab: 'posts', view: 'edit', id: post.id }) } })
    if (post.status === 'published' && post.searchUrl) items.push({ id: 'google', label: 'Googleで表示', group: 'view', external: true, href: post.searchUrl ?? '' })
    if (post.status === 'draft') items.push({ id: 'cancel', label: '取り消す', disabled: busyId === post.id, onSelect: () => void cancelDraft(post) })
    if (post.status === 'scheduled') items.push({ id: 'unschedule', label: '予約を取り消す', lockedReason: publishReason, disabled: !canPublish || busyId === post.id, onSelect: () => void unschedule(post) })
    if (post.instagram?.status === 'failed') items.push({ id: 'ig-retry', label: 'Instagram へ再送', lockedReason: publishReason, disabled: !canPublish || busyId === post.id, onSelect: () => void retryInstagram(post) })
    if (post.status === 'published') items.push({ id: 'remove', label: 'Google から削除する', tone: 'danger', dividerBefore: true, lockedReason: publishReason, disabled: !canPublish || busyId === post.id, onSelect: () => { if (canPublishRef.current && loadedScope.current === scope.current.generation) { removeTicket.current = {}; setActionError(''); setRemoveScope({ id: accountId, generation: scope.current.generation, store, googleLocation, connectionId: connection?.id, connectionRevision: connection?.confirmationRevision }); setConfirmRemove(post) } } })

    if (!canView) return items.map(item => ({ ...item, disabled: true, lockedReason: undefined }))
    return lockMenuItems(canSync, items, 'feature', item => item.id === 'open' || item.id === 'google')
  }

  const validTotal = data && Number.isFinite(data.total) && data.total >= 0 ? Math.trunc(data.total) : null
  const validPerPage = data && Number.isFinite(data.perPage) && data.perPage > 0 ? data.perPage : null
  const pageCount = validTotal !== null && validPerPage !== null ? Math.max(1, Math.ceil(validTotal / validPerPage)) : 1
  const safePage = Math.min(Math.max(1, Number.isFinite(page) ? Math.trunc(page) : 1), pageCount)

  return (
    <>
      <ListToolbarFrame>
        <ListToolbarRow>

          <Select label="種類" aria-label="種類で絞り込み" value={kind} onChange={(value) => { setKind(value as typeof kind); setPage(1) }} options={[{ value: 'all', label: 'すべて' }, ...(['standard', 'event', 'offer'] as GooglePostKind[]).map((k) => ({ value: k, label: KIND_LABELS[k] }))]} />
          <ListToolbarEnd><FavoriteFiltersMenu groups={[favoriteFilterChoices({ id: "posts-state", label: "状態で絞り込み", defaultValue: "all", value: filter, options: FILTER_OPTIONS.map((option) => ({ ...option, disabled: option.value === 'scheduled' && (data?.counts.scheduled ?? 0) === 0 })), onChange: (value) => { setFilter(value as GooglePostFilter); setPage(1) } })]} />
            <Button key={accountId} widthReserve="idle" onClick={() => sync()} disabled={!canSync || syncing} lockedReason={lockedReason} busy={syncing} busyLabel="取り込み中…"><RefreshCw aria-hidden className={styles.icon16} />今すぐ取り込む</Button>
            <PageSizeSelect value={perPage} onChange={(next) => { setPerPage(next); setPage(1) }} />
          </ListToolbarEnd>
        </ListToolbarRow>
      </ListToolbarFrame>
      <LastChecked at={laterTime(lastChecked, connection?.lastPostsSyncedAt)} label="最後に取り込んだ時刻" />
      {syncError ? <Notice tone="warn">{syncError}</Notice> : null}
      {actionError ? <Notice tone="danger">{actionError}</Notice> : null}
      {loading && !data ? <div className={styles.stateBox}><ListState kind="loading" title="投稿を読み込んでいます" /></div> : null}
      {loadError ? <div className={styles.stateBox}><ListState kind="error" title="投稿を表示できませんでした" description={loadError} onRetry={() => load()} /></div> : null}
      {data ? (
        validTotal === 0 && !loading ? (
          <div className={styles.stateBox}>
            <ListState kind="empty" title={filter === 'all' ? 'まだ投稿がありません' : 'その状態の投稿はありません'} description="「投稿を作る」から最新情報・イベント・特典を作れます。" emptyPreset="readonly" />
          </div>
        ) : (
          <>
            <DataTable label="投稿一覧" columnSizing="content">
              <thead>
                <TableHeadRow>
                  <Th>種類</Th>
                  <Th grow>内容</Th>
                  <Th>日時</Th>
                  <Th>状態</Th>
                  <Th columnKind="menu">操作</Th>
                </TableHeadRow>
              </thead>
              <tbody>
                {data.posts.map((post) => {
                  const badge = statusBadge(post)
                  const igBadge = instagramBadge(post)
                  const name = post.title ?? post.summary
                  return (
                    <Tr key={post.id} data-row-id={post.id}>
                      <Td><KindChip kind={post.kind} /></Td>
                      <Td grow>
                        <div className={styles.postContentCell}>
                          <TruncatedText className={styles.postTitle} value={String(name ?? '')} />
                          {post.origin === 'google' ? <span className={styles.postMeta}>Googleで作成</span> : null}
                        </div>
                      </Td>
                      <DateCell>{postWhen(post)}</DateCell>
                      <Td>
                        <div className={styles.postBadges}>
                          <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
                          {igBadge ? <StatusBadge tone={igBadge.tone} title={igBadge.title}>{igBadge.label}</StatusBadge> : null}
                        </div>
                      </Td>
                      <ActionCell>
                        <RowMenu label={`投稿「${name}」の操作`} items={menuItems(post)} triggerProps={{ disabled: !canView }} open={canView && menuFor === post.id} onOpenChange={(next) => { if (canView || !next) setMenuFor(next ? post.id : null) }} />
                      </ActionCell>
                    </Tr>
                  )
                })}
              </tbody>
            </DataTable>
            <Pagination
              page={safePage}
              pageCount={pageCount}
              onPageChange={setPage}
              summary={validTotal !== null ? `投稿 ${formatNumber(validTotal)} 件・時刻はすべて日本時間（Asia/Tokyo）` : '投稿 件数を確認できません'}
            />
          </>
        )
      ) : null}
      <ConfirmDialog
        confirmDisabled={!canPublish}
        confirmLockedReason={publishReason}
        open={confirmRemove !== null && removeScope?.generation === scope.current.generation}
        title="この投稿をGoogleから削除しますか？"
        deleteName={confirmRemove?.title || confirmRemove?.summary || 'この投稿'}
        description="削除すると元に戻せません。もう一度公開するには、新しく投稿を作り直してください。"
        confirmLabel="削除する"
        destructive
        busy={busyId === confirmRemove?.id}
        error={actionError || undefined} onSuccess={() => { removeTicket.current = null; setConfirmRemove(null) }} onConfirm={() => { if (renderedRemoveTicket && renderedRemoveTicket === removeTicket.current && alive.current && canPublishRef.current && removeScope?.generation === scope.current.generation) return removePost() }}
        onCancel={() => { removeTicket.current = null; setConfirmRemove(null) }}
      >{removeScope ? <OperationTargetSummary accounts={[{ id: removeScope.id }]} store={removeScope.store} externalTarget={{ label: 'Googleの店舗', name: removeScope.googleLocation }} /> : null}</ConfirmDialog>
    </>
  )
}

interface PostForm {
  kind: GooglePostKind
  summary: string
  title: string
  start: string
  end: string
  ctaType: GooglePostCtaType | ''
  ctaUrl: string
  couponCode: string
  redeemOnlineUrl: string
  termsConditions: string
  mediaId: string | null
  mediaFilename: string | null
  mediaSourceUrl: string | null
  mediaOriginalId: string | null
  igMediaId: string | null
  igMediaFilename: string | null
  igMediaSourceUrl: string | null
  igOriginalId: string | null
  /** 2枚目からの画像（Instagram にだけ出す）。 */
  igExtras: PostExtraImage[]
  /** Instagram にも同時投稿するか（新しい投稿は既定でオン）。 */
  igEnabled: boolean
  /** Instagram 用の文章。空なら本文をそのまま使う。 */
  igCaption: string
  publishMode: 'now' | 'scheduled'
  /** 公開する日時（日本時間の `YYYY-MM-DDTHH:mm`）。 */
  publishAt: string
}

function emptyForm(kind: GooglePostKind): PostForm {
  return { kind, summary: '', title: '', start: '', end: '', ctaType: '', ctaUrl: '', couponCode: '', redeemOnlineUrl: '', termsConditions: '', mediaId: null, mediaFilename: null, mediaSourceUrl: null, mediaOriginalId: null, igMediaId: null, igMediaFilename: null, igMediaSourceUrl: null, igOriginalId: null, igExtras: [], igEnabled: true, igCaption: '', publishMode: 'now', publishAt: '' }
}

function formFromPost(post: GooglePost): PostForm {
  const join = (date?: string, time?: string) => (date ? `${date}T${time || '00:00'}` : '')
  return {
    kind: post.kind === 'alert' ? 'standard' : post.kind,
    summary: post.summary,
    title: post.title ?? '',
    start: join(post.schedule?.startDate, post.schedule?.startTime),
    end: join(post.schedule?.endDate, post.schedule?.endTime),
    ctaType: post.cta?.type ?? '',
    ctaUrl: post.cta?.url ?? '',
    couponCode: post.offer?.couponCode ?? '',
    redeemOnlineUrl: post.offer?.redeemOnlineUrl ?? '',
    termsConditions: post.offer?.termsConditions ?? '',
    mediaId: post.media[0]?.mediaId ?? null,
    mediaFilename: post.media[0]?.filename ?? null,
    mediaSourceUrl: post.media[0]?.sourceUrl ?? null,
    mediaOriginalId: post.media[0]?.originalMediaId ?? null,
    igMediaId: post.instagram?.mediaId ?? null,
    igMediaFilename: null,
    igMediaSourceUrl: null,
    igOriginalId: post.instagram?.originalMediaId ?? null,
    igExtras: (post.instagram?.extraMedia ?? []).map((extra) => ({ ...extra, filename: null, url: '' })),
    igEnabled: post.instagram?.enabled ?? false,
    igCaption: post.instagram?.caption ?? '',
    publishMode: post.publishMode === 'scheduled' ? 'scheduled' : 'now',
    publishAt: publishAtToField(post.publishAt),
  }
}

/**
 * 送る形は今の画面と同じ（日時は「日付」と「時刻」に分けて送る）。
 * `igAvailable` が false（Instagram をつないでいない）ときは、画面に区画が出ないので必ず「出さない」で送る。
 */
function draftInputFrom(form: PostForm, igAvailable: boolean): GooglePostDraftInput {
  const [startDate = '', startTime = ''] = form.start.split('T')
  const [endDate = '', endTime = ''] = form.end.split('T')
  return {
    kind: form.kind,
    summary: form.summary.trim(),
    title: form.kind === 'standard' ? null : form.title.trim() || null,
    schedule: form.kind === 'standard' ? null : { startDate, startTime, endDate, endTime },
    cta: form.kind !== 'offer' && form.ctaType ? { type: form.ctaType, url: form.ctaType === 'call' ? null : form.ctaUrl.trim() || null } : null,
    offer: form.kind === 'offer' ? { couponCode: form.couponCode.trim() || null, redeemOnlineUrl: form.redeemOnlineUrl.trim() || null, termsConditions: form.termsConditions.trim() || null } : null,
    mediaId: form.mediaId,
    mediaOriginalId: form.mediaOriginalId,
    publishMode: form.publishMode,
    publishAt: form.publishMode === 'scheduled' ? publishAtFromField(form.publishAt) : null,
    instagram: igAvailable ? { enabled: form.igEnabled, caption: form.igCaption.trim() || null, mediaId: form.igMediaId, originalMediaId: form.igOriginalId, extraMedia: form.igExtras.map(({ mediaId, originalMediaId }) => ({ mediaId, originalMediaId })) } : { enabled: false, caption: null, mediaId: null, originalMediaId: null },
  }
}

/**
 * 投稿の画像の欄。Google と Instagram で1つ。
 * 画像が無いときは共通の画像の欄（登録メディアから選ぶ・ファイルをドロップ）を出す。入れた画像は Google と Instagram の両方に使い、切り取りはそれぞれ調整できる。
 */
function PostImages({ images, instagram, adding, addNote, editable, busy, lockedReason, onFile, onExtraFiles, onMediaPick, onExtraMediaPick, selected, onSelect, onRemove, onReorder, onEditCaption, children }: {
  /** 入っている画像（1枚目から順に）。1枚目は Google と Instagram、2枚目からは Instagram にだけ出る。 */
  images: PostRowImage[]
  /** Instagram にも投稿する。オンのときだけ、2枚目からを足せる。 */
  instagram: boolean
  /** まとめて足している途中の進み具合。 */
  adding: { done: number; total: number } | null
  /** 足せなかった画像の知らせ。画像のすぐ下に出す。 */
  addNote: string
  editable: boolean
  busy: boolean
  lockedReason?: string
  /** 1枚目として選んだファイル。 */
  onFile: (file: File) => void
  /** 2枚目からの画像として選んだファイル（まとめて選べる）。 */
  onExtraFiles: (files: File[]) => void
  onMediaPick: () => void
  onExtraMediaPick: () => void
  /** 選んでいる画像の番号。 */
  selected: string | null
  onSelect: (index: number) => void
  onRemove: (index: number) => void
  onReorder: (ids: string[]) => void
  /** Instagram 用の文章の欄を出す。出せないとき・もう出ているときは渡さない。 */
  onEditCaption?: () => void
  /** 「Instagram にも投稿する」の切り替え。つないでいない店では渡さない。 */
  children?: ReactNode
}) {
  const fileInput = useRef<HTMLInputElement>(null)
  return <div className={styles.platformImagePanel} data-post-images>
    <div className={styles.platformImageHead}><strong>画像</strong><span className={styles.optionalLabel}>任意</span></div>
    {/* 端末の画像を選ぶ入口。スマホではドロップできないので、ボタンからも選べるようにしておく。 */}
    {images.length > 0 ? <input ref={fileInput} type="file" multiple accept="image/png,image/jpeg,image/webp,image/gif" className="sr-only" onChange={(event) => { const files = Array.from(event.target.files ?? []); if (files.length) onExtraFiles(files); event.target.value = '' }} /> : null}
    {images.length ? editable
      ? <PostImageRow images={images} instagram={instagram} adding={adding} busy={busy} lockedReason={lockedReason}
          onAddFile={() => fileInput.current?.click()} onMediaPick={onExtraMediaPick} selected={selected} onSelect={onSelect} onRemove={onRemove} onReorder={onReorder} />
      : <div className={styles.postImageThumbs}>
          {images.map((image, index) => <div key={image.id} className={styles.postImageFrame}><img src={image.url} alt={`${index + 1}枚目の投稿画像`} title={image.filename ?? undefined} /></div>)}
        </div>
    : editable ? <>
      <MediaSlot kind="image" title="画像を追加" accept="image/png,image/jpeg,image/webp,image/gif" maxBytes={10 * 1024 * 1024}
        disabled={busy} lockedReason={lockedReason} onFile={onFile} onMediaPick={onMediaPick} />
    </> : <p className={styles.platformImageHelp}>画像はありません。</p>}
    {addNote ? <Notice tone="warn">{addNote}</Notice> : null}
    {children || onEditCaption ? <div className={styles.postImageInstagram}>
      {children}
      {onEditCaption ? <Button variant="text" lockedReason={lockedReason} onClick={onEditCaption} disabled={busy}>Instagram の文章を変更する</Button> : null}
    </div> : null}
  </div>
}

/** 投稿を作る・直す。 */
export function PostEditor({ accountId, kind: kindFromUrl, postId, go, mediaUpload, adjustTarget }: { accountId: string; kind: GooglePostKind; postId: string | null; go: GoogleNav; mediaUpload?: MediaUploadHelpers; adjustTarget?: CropTarget }) {
  const saveErrors = useSaveFormErrors()
  const { allowed: canEdit, lockedReason } = useGooglePermission()
  const openedAdjust = useRef(false)
  const accountName = useOptionalAccount()?.selectedAccount?.name ?? 'お店の名前'

  const [form, setForm] = useState<PostForm>(emptyForm(kindFromUrl))
  const [initial, setInitial] = useState<PostForm>(emptyForm(kindFromUrl))
  const [loading, setLoading] = useState(Boolean(postId))
  const [loadError, setLoadError] = useState('')
  const [draftEditable, setEditable] = useState(true)
  const editable = draftEditable && canEdit
  const [picker, setPicker] = useState<CropTarget | null>(null)
  /* both：新しく選んだ画像。切り取りを確定したら Google と Instagram の両方に入れる（切り取りの調整だけのときは片方だけ）。 */
  /* extra は2枚目からの画像の切り取り（'new' は足す、数字はその順番の画像を直す）。 */
  const [crop, setCrop] = useState<{ target: CropTarget; source: CropSource; preserveOriginal: boolean; both?: boolean; extra?: number | 'new'; step?: { current: number; total: number } } | null>(null)
  /* Instagram の1枚目の形。2枚目からはこの形にそろえる。 */
  const [igFirstRatio, setIgFirstRatio] = useState<number | null>(null)
  const [extraPick, setExtraPick] = useState(false)
  /* まとめて足している間の進み具合と、足せなかった画像の知らせ。 */
  const [adding, setAdding] = useState<{ done: number; total: number } | null>(null)
  const [addNote, setAddNote] = useState('')
  const [igCaptionOpen, setIgCaptionOpen] = useState(false)
  const [previewTab, setPreviewTab] = useState<'google' | 'instagram'>('google')
  /* いま選んでいる画像。並びと「見え方」で同じ物を指すよう、順番ではなく画像の番号で持つ（無ければ1枚目）。 */
  const [selectedImage, setSelectedImage] = useState<string | null>(null)
  const [cropSources, setCropSources] = useState<Partial<Record<CropTarget, CropSource>>>({})
  const [busy, setBusy] = useState<'save' | 'confirm' | null>(null)
  const [actionError, setActionError] = useState('')
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<keyof PostForm, string>>>({})
  /* 保存済みの元画像。切り取りの窓に渡す source を替えると窓が初めに戻るので、別に覚える。 */
  const savedOriginal = useRef<{ file: File; id: string } | null>(null)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const [upload, setUpload] = useState<{ busy: boolean; progress: number; error: string }>({ busy: false, progress: 0, error: '' })
  const [igState, setIgState] = useState<InstagramConnectionStatus['state'] | null>(null)

  /* Instagram をつないでいるときだけ同時投稿の区画を出す（「出す＝使える」）。 */
  useEffect(() => {
    let alive = true
    api.instagram.connection(accountId)
      .then((response) => { if (alive) setIgState(response.success ? response.data.state : 'unconfigured') })
      .catch(() => { if (alive) setIgState('unconfigured') })
    return () => { alive = false }
  }, [accountId])
  const igAvailable = igState === 'connected'

  useEffect(() => {
    setLoadError('')
    setActionError('')
    setFieldErrors({})
    if (!postId) {
      setForm(emptyForm(kindFromUrl))
      setInitial(emptyForm(kindFromUrl))
      setIgCaptionOpen(false)
      setEditable(true)
      setLoading(false)
      return
    }
    let alive = true
    setLoading(true)
    restaurantGoogleApi.post(accountId, postId)
      .then(async (response) => {
        if (!alive) return
        const next = formFromPost(response.post)
        if (next.igMediaId) {
          if (next.igMediaId === next.mediaId) {
            next.igMediaFilename = next.mediaFilename
            next.igMediaSourceUrl = next.mediaSourceUrl
          } else {
            const media = await api.media.detail(next.igMediaId, accountId)
            if (media.success) {
              next.igMediaFilename = media.data.item.filename
              next.igMediaSourceUrl = media.data.item.url
            }
          }
        }
        if (!alive) return
        setForm(next)
        setInitial(next)
        setIgCaptionOpen(Boolean(next.igCaption))
        setEditable(response.post.status === 'draft')
      })
      .catch((err) => { if (alive) setLoadError(errorMessage(err, '投稿を読み込めませんでした。')) })
      .finally(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [accountId, postId, kindFromUrl])

  const dirty = canEdit && JSON.stringify(form) !== JSON.stringify(initial)
  const { leaveTarget, confirmLeave, cancelLeave } = useUnsavedGuard({ dirty, busy: busy !== null })

  const selectRegisteredMedia = async (item: MediaItem) => {
    if (!editable || !picker) return
    const blob = await api.media.readContent(item.id, accountId)
    setCrop({ target: picker, source: { file: new File([blob], item.filename, { type: blob.type || item.mimeType || 'image/jpeg' }), name: item.filename, mediaId: item.id }, preserveOriginal: false, ...(extraPick ? { extra: 'new' as const } : { both: true }) })
    setPicker(null)
    setExtraPick(false)
  }

  const uploadMedia = async (file: File): Promise<MediaItem> => {
    if (!canEdit) throw new Error(lockedReason ?? '画像を変更できません。')
    if (!mediaUpload) throw new Error('画像のアップロードを利用できません。')
    const problem = mediaUpload.validate(file)
    if (problem) throw new Error(problem)
    const metadata = await mediaUpload.extractMetadata(file)
    const prepared = await api.media.prepareUploads({ accountId, files: [{ filename: file.name, mimeType: file.type, sizeBytes: file.size, metadata }] })
    if (!prepared.success) throw new ApiError(500, prepared.error)
    const session = prepared.data.sessions[0]
    if (!session) throw new Error('送信の準備結果を確認できませんでした。')
    const etag = await mediaUpload.put(session, file, (progress) => setUpload((current) => ({ ...current, progress })))
    const completion = await api.media.completeUpload(session.id, { accountId, etag })
    if (!completion.success || !completion.data.mediaId) throw new Error('画像の登録を完了できませんでした。')
    const detail = await api.media.detail(completion.data.mediaId, accountId)
    if (!detail.success) throw new ApiError(500, detail.error)
    return detail.data.item
  }

  const chooseFile = (target: CropTarget, file: File, extra?: 'new') => {
    if (!editable) return
    if (!mediaUpload) { setUpload({ busy: false, progress: 0, error: '画像のアップロードを利用できません。' }); return }
    const problem = mediaUpload.validate(file)
    if (problem) { setUpload({ busy: false, progress: 0, error: problem }); return }
    setPicker(null)
    setCrop({ target, source: { file, name: file.name }, preserveOriginal: true, ...(extra ? { extra } : { both: true }) })
  }

  /**
   * 2枚目からの画像を、まとめて足す。切り取りの窓は開かず、1枚目と同じ形に真ん中で切り取る（あとから1枚ずつ直せる）。
   * 途中で失敗した画像は飛ばし、足せた画像はそのまま残して、何が足せなかったかを知らせる。
   */
  const addExtras = async (picked: { name: string; file?: File; mediaId?: string }[]) => {
    if (!editable || upload.busy) return
    setAddNote('')
    if (!mediaUpload) { setUpload({ busy: false, progress: 0, error: '画像のアップロードを利用できません。' }); return }
    if (!igFirstRatio) { setUpload({ busy: false, progress: 0, error: '1枚目の画像を読み込んでいます。少し待ってから、もう一度選んでください。' }); return }
    const room = POST_IMAGE_MAX - 1 - form.igExtras.length
    const targets = picked.slice(0, room)
    const failed: string[] = []
    setUpload({ busy: true, progress: 0, error: '' })
    for (const [index, item] of targets.entries()) {
      if (!alive.current) return
      setAdding({ done: index, total: targets.length })
      try {
        const problem = item.file ? mediaUpload.validate(item.file) : null
        if (problem) { failed.push(`${item.name}（${problem}）`); continue }
        const blob = item.file ?? await api.media.readContent(item.mediaId ?? '', accountId)
        const source = item.file ?? new File([blob], item.name, { type: blob.type || 'image/jpeg' })
        const cropped = await autoCropForInstagram(source, item.name, igFirstRatio)
        const originalMediaId = item.mediaId ?? (await uploadMedia(source)).id
        const saved = await uploadMedia(cropped)
        const image: PostExtraImage = { mediaId: saved.id, originalMediaId, filename: item.name, url: saved.url }
        setForm((current) => ({ ...current, igExtras: [...current.igExtras, image].slice(0, POST_IMAGE_MAX - 1) }))
      } catch (err) {
        failed.push(`${item.name}（${errorMessage(err, '画像を保存できませんでした。').replace(/。$/, '')}）`)
      }
    }
    setAdding(null)
    setUpload({ busy: false, progress: 100, error: '' })
    setPreviewTab('instagram')
    setAddNote([
      failed.length ? `${failed.length}枚は追加できませんでした：${failed.join('、')}。` : '',
      picked.length > room ? `画像は合わせて${POST_IMAGE_MAX}枚までなので、${picked.length - room}枚は追加していません。` : '',
    ].join(''))
  }

  /** Instagram の1枚目の形を変えたら、2枚目からも同じ形に切り取り直す（Instagram が1枚目の形で全部を切るため）。 */
  const reshapeExtras = async (ratio: number) => {
    const failed: string[] = []
    setAddNote('')
    setUpload({ busy: true, progress: 0, error: '' })
    for (const extra of form.igExtras) {
      if (!alive.current) return
      const name = extra.filename ?? '画像.jpg', originalMediaId = extra.originalMediaId ?? extra.mediaId
      try {
        const blob = await api.media.readContent(originalMediaId, accountId)
        const saved = await uploadMedia(await autoCropForInstagram(new File([blob], name, { type: blob.type || 'image/jpeg' }), name, ratio))
        setForm((current) => ({ ...current, igExtras: current.igExtras.map((item) => item.mediaId === extra.mediaId ? { mediaId: saved.id, originalMediaId, filename: extra.filename, url: saved.url } : item) }))
      } catch { failed.push(name) }
    }
    setUpload({ busy: false, progress: 100, error: '' })
    if (failed.length) setAddNote(`${failed.length}枚は1枚目と同じ形にできませんでした：${failed.join('、')}。画像を選んで調整してください。`)
  }

  const selectRegisteredExtras = async (items: MediaItem[]) => {
    if (!editable) return
    if (items.length === 1) { await selectRegisteredMedia(items[0]); return }
    setPicker(null)
    setExtraPick(false)
    void addExtras(items.map((item) => ({ name: item.filename, mediaId: item.id })))
  }

  const openCropFromMedia = useCallback(async (target: CropTarget, mediaId: string, name: string, extra?: number) => {
    if (!editable) return
    setUpload({ busy: true, progress: 0, error: '' })
    try {
      const blob = await api.media.readContent(mediaId, accountId)
      setCrop({ target, source: { file: new File([blob], name, { type: blob.type || 'image/jpeg' }), name, mediaId }, preserveOriginal: false, extra })
    } catch (err) {
      setUpload({ busy: false, progress: 0, error: errorMessage(err, '画像を読み込めませんでした。') })
      return
    }
    setUpload({ busy: false, progress: 0, error: '' })
  }, [accountId, editable])

  useEffect(() => {
    if (editable && !loading && postId && adjustTarget && !openedAdjust.current) {
      openedAdjust.current = true
      const mediaId = adjustTarget === 'google' ? (form.mediaOriginalId ?? form.mediaId) : (form.igOriginalId ?? form.igMediaId)
      const name = adjustTarget === 'google' ? form.mediaFilename : form.igMediaFilename
      if (mediaId) void openCropFromMedia(adjustTarget, mediaId, name ?? '画像.jpg')
    }
  }, [loading, postId, adjustTarget, form.mediaOriginalId, form.mediaId, form.igOriginalId, form.igMediaId, form.mediaFilename, form.igMediaFilename, openCropFromMedia, editable])

  const adjustCrop = (target: CropTarget) => {
    if (!editable) return
    const source = cropSources[target]
    if (source) { setCrop({ target, source, preserveOriginal: false }); return }
    const mediaId = target === 'google' ? (form.mediaOriginalId ?? form.mediaId) : (form.igOriginalId ?? form.igMediaId)
    const name = target === 'google' ? form.mediaFilename : form.igMediaFilename
    if (mediaId) void openCropFromMedia(target, mediaId, name ?? '画像.jpg')
  }

  /* 2枚目からの画像：切り取りを直す・外す・並べ替える。 */
  const adjustExtra = (index: number) => {
    const extra = form.igExtras[index]
    if (editable && extra) void openCropFromMedia('instagram', extra.originalMediaId ?? extra.mediaId, extra.filename ?? '画像.jpg', index)
  }
  /* 画像の並び。1枚目は Google と Instagram、2枚目からは Instagram にだけ出る。 */
  const igOn = igAvailable && form.igEnabled
  const firstId = form.mediaSourceUrl ? (igOn ? form.igMediaId : null) ?? form.mediaId ?? 'first' : null
  const postImages: PostRowImage[] = firstId ? [
    { id: firstId, url: form.mediaSourceUrl ?? '', filename: form.mediaFilename },
    ...(igOn ? form.igExtras.map((extra) => ({ id: extra.mediaId, url: extra.url || api.media.contentUrl(extra.mediaId, accountId), filename: extra.filename })) : []),
  ] : []
  /* 2枚目からの画像を1枚目にする。Instagram 用の形は Google（4:3）に合わないので、続けて Google 用の切り取りを開く。 */
  const promote = (extra: PostExtraImage, rest: PostExtraImage[]) => {
    const url = extra.url || api.media.contentUrl(extra.mediaId, accountId)
    setCropSources({})
    set({ mediaId: extra.mediaId, mediaFilename: extra.filename, mediaSourceUrl: url, mediaOriginalId: extra.originalMediaId, igMediaId: extra.mediaId, igMediaFilename: extra.filename, igMediaSourceUrl: url, igOriginalId: extra.originalMediaId, igExtras: rest })
    setSelectedImage(null)
    void openCropFromMedia('google', extra.originalMediaId ?? extra.mediaId, extra.filename ?? '画像.jpg')
  }
  /* いまの1枚目を、2枚目からの画像の形にする（Instagram 用の切り取りを持っていく）。 */
  const firstAsExtra = (): PostExtraImage | null => {
    const mediaId = form.igMediaId ?? form.mediaId
    return mediaId ? { mediaId, originalMediaId: form.igOriginalId ?? form.mediaOriginalId, filename: form.igMediaFilename ?? form.mediaFilename, url: form.igMediaSourceUrl ?? form.mediaSourceUrl ?? '' } : null
  }
  const removeImage = (index: number) => {
    if (!editable) return
    setAddNote('')
    if (index > 0) { set({ igExtras: form.igExtras.filter((_, at) => at !== index - 1) }); return }
    if (igOn && form.igExtras.length) { promote(form.igExtras[0], form.igExtras.slice(1)); return }
    setCropSources({})
    set({ mediaId: null, mediaFilename: null, mediaSourceUrl: null, mediaOriginalId: null, igMediaId: null, igMediaFilename: null, igMediaSourceUrl: null, igOriginalId: null })
  }
  const reorderImages = (ids: string[]) => {
    if (!editable || !firstId) return
    const first = firstAsExtra()
    const all = new Map<string, PostExtraImage>(form.igExtras.map((extra) => [extra.mediaId, extra]))
    const ordered = ids.flatMap((id) => id === firstId ? (first ? [{ ...first, mediaId: firstId }] : []) : all.get(id) ?? [])
    if (ids[0] === firstId) { set({ igExtras: ordered.slice(1) }); return }
    if (ordered.length) promote(ordered[0], ordered.slice(1).map((image) => image.mediaId === firstId && first ? first : image))
  }

  const confirmCrop = async (file: File) => {
    if (!editable) return
    if (!crop) return
    setUpload({ busy: true, progress: 0, error: '' })
    try {
      let originalMediaId = crop.source.mediaId ?? null
      if (crop.preserveOriginal && crop.source.file) {
        const kept = savedOriginal.current
        originalMediaId = kept?.file === crop.source.file ? kept.id : (await uploadMedia(crop.source.file)).id
        savedOriginal.current = { file: crop.source.file, id: originalMediaId }
      }
      const item = await uploadMedia(file)
      const googlePatch = { mediaId: item.id, mediaFilename: crop.source.name, mediaSourceUrl: item.url, mediaOriginalId: originalMediaId }
      const instagramPatch = { igMediaId: item.id, igMediaFilename: crop.source.name, igMediaSourceUrl: item.url, igOriginalId: originalMediaId }
      const cropSource = { ...crop.source, mediaId: originalMediaId ?? undefined }
      if (crop.extra !== undefined) {
        /* 2枚目からの画像は Instagram にだけ出す。足すときは最後に、直すときはその順番の画像と入れ替える。 */
        const image: PostExtraImage = { mediaId: item.id, originalMediaId, filename: crop.source.name, url: item.url }
        const at = crop.extra
        if (at !== 'new') setSelectedImage(image.mediaId)
        setForm((current) => ({ ...current, igExtras: at === 'new' ? [...current.igExtras, image].slice(0, POST_IMAGE_MAX - 1) : current.igExtras.map((extra, index) => index === at ? image : extra) }))
      } else if (crop.both) {
        /* 新しく選んだ画像は、1回の切り取りで Google と Instagram の両方に入れる。 */
        /* Instagram に出さない間は、Instagram 用をまだ決めていないことにする（あとからはいにした時に決めてもらう）。 */
        set({ ...googlePatch, ...(igOn ? instagramPatch : { igMediaId: null, igMediaFilename: null, igMediaSourceUrl: null, igOriginalId: null, igExtras: [] }) })
        setCropSources(igOn ? { google: cropSource, instagram: cropSource } : { google: cropSource })
        if (igOn) {
          /* 続けて Instagram の形を決める。やめたときは Google と同じ画像を使う。 */
          setCrop({ target: 'instagram', source: cropSource, preserveOriginal: false, step: { current: 2, total: 2 } })
          setPicker(null)
          setUpload({ busy: false, progress: 100, error: '' })
          return
        }
      } else {
        set(crop.target === 'google' ? googlePatch : instagramPatch)
        setCropSources((current) => ({ ...current, [crop.target]: cropSource }))
        const ratio = crop.target === 'instagram' && form.igExtras.length ? await imageRatioOf(file).catch(() => null) : null
        if (ratio && igFirstRatio && Math.abs(ratio - igFirstRatio) > 0.01) {
          setCrop(null)
          await reshapeExtras(ratio)
          return
        }
      }
      setCrop(null)
      setPicker(null)
      setUpload({ busy: false, progress: 100, error: '' })
    } catch (err) {
      saveErrors.capture(err)
      setUpload({ busy: false, progress: 0, error: errorMessage(err, '画像を保存できませんでした。') })
      throw err
    }
  }

  const validate = () => {
    const errors: Partial<Record<keyof PostForm, string>> = {}
    if ((FIELD_REQUIREMENTS.form_summary.check(form.summary) !== null)) errors.summary = '本文を入力してください。'
    else if (form.summary.length > 1500) errors.summary = '本文は1,500文字までです。'
    if (form.kind !== 'standard') {
      if ((FIELD_REQUIREMENTS.form_title.check(form.title) !== null)) errors.title = `${form.kind === 'event' ? 'イベントタイトル' : '特典タイトル'}を入力してください。`
      if ((FIELD_REQUIREMENTS.form_start.check(form.start) !== null)) errors.start = '期間のはじめの日時を入力してください。'
      if ((FIELD_REQUIREMENTS.form_end.check(form.end) !== null)) errors.end = '期間のおわりの日時を入力してください。'
      else if (form.start && form.end < form.start) errors.end = '期間のおわりは、はじめより後にしてください。'
    }
    if (form.publishMode === 'scheduled') {
      const at = publishAtFromField(form.publishAt)
      if (!at) errors.publishAt = '公開する日時を入力してください。'
      else if (Date.parse(at) <= Date.now()) errors.publishAt = '公開する日時は、今より後にしてください。'
    }
    setFieldErrors(errors)
    const first = (['title', 'start', 'end', 'summary', 'publishAt'] as const).find((key) => errors[key])
    if (first) {
      const field = document.getElementById(`gb-post-${first}`)
      field?.focus()
      field?.scrollIntoView({ block: 'center' })
      return false
    }
    // Instagram にも投稿するときの入力検証。
    // 画像は欄ではなく「選ぶ」操作なので、欄の下ではなく帯で知らせる。
    if (igAvailable && form.igEnabled) {
      if (!form.igMediaId) {
        setActionError('Instagram にも投稿するときは、画像を1枚選んでください。')
        return false
      }
      if (form.igCaption.length > 2200) {
        setActionError('Instagram 用の文章は2,200文字までです。')
        return false
      }
    }
    return true
  }

  const save = async (): Promise<string | null> => {
    if (!editable || busy !== null) return null
    setActionError('')
    if (upload.busy || !validate()) return null
    setBusy('save')
    setActionError('')
    try {
      const input = draftInputFrom(form, igAvailable)
      const response = postId ? await restaurantGoogleApi.savePost(accountId, postId, input) : await restaurantGoogleApi.createPost(accountId, input)
      setInitial(form)
      return response.post.id
    } catch (err) {
      const fieldFailure = saveErrors.capture(err)

      { if (!fieldFailure)
      setActionError(errorMessage(err, '下書きを保存できませんでした。')) }
      return null
    } finally {
      setBusy(null)
    }
  }

  const saveDraft = async () => {
    const id = await save()
    // 保存できたことを知らせる。
    if (id) notifySaved('下書きを保存しました')
    if (id && !postId) go({ tab: 'posts', view: 'edit', id })
  }

  const openConfirm = async () => {
    if (!editable || busy !== null) return
    const id = await save()
    setBusy(null)
    if (id) go({ tab: 'posts', view: 'confirm', id })
  }

  if (loading) return <SaveErrorScope errors={saveErrors}><div className={styles.stateBox}><ListState kind="loading" title="投稿を読み込んでいます" /></div></SaveErrorScope>
  if (loadError) return <SaveErrorScope errors={saveErrors}><ListState kind="error" title="投稿を表示できませんでした" description={loadError} /></SaveErrorScope>

  const withPeriod = form.kind !== 'standard'
  const set = (patch: Partial<PostForm>) => {
    setForm((current) => ({ ...current, ...patch }))
    setFieldErrors((current) => Object.fromEntries(Object.entries(current).filter(([key]) => !(key in patch))))
  }
  /* Instagram にも出すようにしたとき、まだ Instagram の画像が無ければ Google の画像を入れ、続けて Instagram 用の切り取りを開く。やめたときは Google と同じ画像のまま。 */
  const toggleInstagram = (next: boolean) => {
    /* Google と同じ画像のまま（前に保存した下書きなど）も、まだ決めていない扱いにする。 */
    const first = next && (!form.igMediaId || form.igMediaId === form.mediaId) && form.mediaId
    set(first ? { igEnabled: true, igMediaId: form.mediaId, igMediaFilename: form.mediaFilename, igMediaSourceUrl: form.mediaSourceUrl, igOriginalId: form.mediaOriginalId }
      : { igEnabled: next })
    if (first) void openCropFromMedia('instagram', form.mediaOriginalId ?? first, form.mediaFilename ?? '画像.jpg')
  }

  return (
    <SaveErrorScope errors={saveErrors}><>
      {!draftEditable ? <Notice tone="warn">この投稿はもう編集できません（送信済み、または送信手続き中です）。</Notice> : null}
      <Card appearance="outlined" layout="vertical" padding="default" gap="normal">
        <SectionHeader size="small" title={<>{postId ? '投稿を直す' : '投稿を作る'}</>} />
        <div className={styles.editorColumns} data-post-editor-columns>
          <div className={styles.editorMain}>
            <Field density="compact" label="本文" htmlFor="gb-post-summary" error={fieldErrors.summary} requirement={FIELD_REQUIREMENTS.form_summary}>
              <SaveErrorField names={["summary","form.summary"]}><TextArea density="compact" height="post" id="gb-post-summary" value={form.summary} onChange={(e) => set({ summary: e.target.value })} disabled={!editable} maxLength={1500} aria-describedby="gb-post-summary-count" /></SaveErrorField>
              <span id="gb-post-summary-count" className="sr-only">{`${form.summary.length} / 1,500 文字`}</span>
            </Field>
            <SaveErrorField names={["mediaSourceUrl","form.mediaSourceUrl","media_source_url","form.media_source_url"]}><PostImages
              images={postImages} instagram={igOn} adding={adding} addNote={addNote}
              editable={draftEditable} lockedReason={lockedReason} busy={!canEdit || busy !== null || upload.busy}
              onFile={(file) => chooseFile('google', file)} onExtraFiles={(files) => files.length === 1 ? chooseFile('instagram', files[0], 'new') : void addExtras(files.map((file) => ({ name: file.name, file })))}
              onMediaPick={() => { if (editable) setPicker('google') }} onExtraMediaPick={() => { if (editable) { setExtraPick(true); setPicker('instagram') } }}
              selected={selectedImage} onSelect={(index) => { setSelectedImage(postImages[index]?.id ?? null); if (index > 0) setPreviewTab('instagram') }}
              onRemove={removeImage} onReorder={reorderImages}
              onEditCaption={igAvailable && form.igEnabled && !igCaptionOpen ? () => setIgCaptionOpen(true) : undefined}
            >
              {igAvailable ? (
                <div className={styles.igToggleRow}>
                  {draftEditable ? <>
                  <SaveErrorField names={["igEnabled","form.igEnabled","ig_enabled","enabled","form.ig_enabled"]}>
                    <Toggle checked={form.igEnabled} label="Instagram にも投稿する" lockedReason={lockedReason} disabled={!editable} onChange={(next) => { if (editable) toggleInstagram(next) }} />
                  </SaveErrorField>
                  <span className={styles.igToggleLabel}>Instagram にも投稿する</span>
                  </> : <span className={styles.igToggleLabel}>{`Instagram にも投稿する：${form.igEnabled ? 'はい' : 'いいえ'}`}</span>}
                </div>
              ) : null}
            </PostImages></SaveErrorField>
            <div className={styles.fieldPair}>
              <Field density="compact" label="種類" grow>
                <SaveErrorField names={["kind","form.kind"]}><Select
                  aria-label="投稿の種類"
                  size="full"
                  value={form.kind}
                  disabled={Boolean(postId) || !editable}
                  onChange={(value) => go({ tab: 'posts', view: 'new', kind: value })}
                  options={(['standard', 'event', 'offer'] as GooglePostKind[]).map((k) => ({ value: k, label: KIND_LABELS[k] }))}
                /></SaveErrorField>
              </Field>
              <Field density="compact" label="ボタン" optional grow>
                <SaveErrorField names={["ctaType","form.ctaType","cta_type","type","form.cta_type"]}><Select
                  aria-label="ボタンの種類"
                  size="full"
                  value={form.kind === 'offer' ? '' : form.ctaType}
                  onChange={(v) => set({ ctaType: v as GooglePostCtaType | '' })}
                  options={[{ value: '', label: form.kind === 'offer' ? 'なし（特典は Google の決まりで付けられません）' : emptyValue('none') }, ...(Object.keys(CTA_LABELS) as GooglePostCtaType[]).map((k) => ({ value: k, label: CTA_LABELS[k] }))]}
                  disabled={!editable || form.kind === 'offer'}
                /></SaveErrorField>
              </Field>
            </div>
            {withPeriod ? (
              <div className={styles.fieldGroup}>
                <Field density="input" label="タイトル（特典・イベントのとき）" htmlFor="gb-post-title" error={fieldErrors.title} requirement={FIELD_REQUIREMENTS.form_title}>
                  <SaveErrorField names={["title","form.title"]}><TextField id="gb-post-title" value={form.title} onChange={(e) => set({ title: e.target.value })} disabled={!editable} maxLength={100} /></SaveErrorField>
                </Field>
                <div className={styles.fieldPair}>
                  <Field density="input" label="期間 はじめ" htmlFor="gb-post-start" error={fieldErrors.start} grow requirement={FIELD_REQUIREMENTS.form_start}>
                    <SaveErrorField names={["start","form.start"]}><DateTimeField size="compact" id="gb-post-start" invalid={Boolean(fieldErrors.start)} value={form.start} onChange={(next) => set({ start: next })} disabled={!editable} /></SaveErrorField>
                  </Field>
                  <Field density="input" label="期間 おわり" htmlFor="gb-post-end" error={fieldErrors.end} grow requirement={FIELD_REQUIREMENTS.form_end}>
                    <SaveErrorField names={["end","form.end"]}><DateTimeField size="compact" id="gb-post-end" invalid={Boolean(fieldErrors.end)} value={form.end} onChange={(next) => set({ end: next })} disabled={!editable} /></SaveErrorField>
                  </Field>
                </div>
              </div>
            ) : null}
            <Field density="input" label="リンク先" htmlFor="gb-post-cta-url">
              <SaveErrorField names={["ctaUrl","form.ctaUrl","cta_url","form.cta_url"]}><TextField id="gb-post-cta-url" type="url" placeholder="https://" value={form.ctaUrl} onChange={(e) => set({ ctaUrl: e.target.value })} disabled={!editable || form.kind === 'offer' || !form.ctaType || form.ctaType === 'call'} maxLength={500} /></SaveErrorField>
            </Field>
            <Field density="compact" label="公開方法">
              <Select
                aria-label="公開方法"
                size="full"
                value={form.publishMode}
                onChange={(value) => set({ publishMode: value === 'scheduled' ? 'scheduled' : 'now' })}
                options={[{ value: 'now', label: '今すぐ' }, { value: 'scheduled', label: '日時を指定' }]}
                disabled={!editable}
              />
            </Field>
            {form.publishMode === 'scheduled' ? (
              <Field density="input" label="公開する日時" htmlFor="gb-post-publishAt" error={fieldErrors.publishAt} requirement={FIELD_REQUIREMENTS.form_publish_at}>
                <SaveErrorField names={["publishAt","form.publishAt"]}><DateTimeField size="compact" id="gb-post-publishAt" invalid={Boolean(fieldErrors.publishAt)} value={form.publishAt} onChange={(next) => set({ publishAt: next })} disabled={!editable} /></SaveErrorField>
              </Field>
            ) : null}
            {form.kind === 'offer' ? (
              <div className={styles.fieldGroup}>
                <div className={styles.fieldPair}>
                  <Field density="input" label="クーポンコード" optional htmlFor="gb-post-coupon" grow>
                    <SaveErrorField names={["couponCode","form.couponCode","coupon_code","form.coupon_code"]}><TextField id="gb-post-coupon" value={form.couponCode} onChange={(e) => set({ couponCode: e.target.value })} disabled={!editable} maxLength={40} /></SaveErrorField>
                  </Field>
                  <Field density="input" label="特典の利用リンク" optional htmlFor="gb-post-redeem" grow>
                    <SaveErrorField names={["redeemOnlineUrl","form.redeemOnlineUrl","redeem_online_url","form.redeem_online_url"]}><TextField id="gb-post-redeem" type="url" placeholder="https://" value={form.redeemOnlineUrl} onChange={(e) => set({ redeemOnlineUrl: e.target.value })} disabled={!editable} maxLength={200} /></SaveErrorField>
                  </Field>
                </div>
                <Field density="input" label="利用条件" optional htmlFor="gb-post-terms">
                  <SaveErrorField names={["termsConditions","form.termsConditions","terms_conditions","form.terms_conditions"]}><TextField id="gb-post-terms" value={form.termsConditions} onChange={(e) => set({ termsConditions: e.target.value })} disabled={!editable} maxLength={300} /></SaveErrorField>
                </Field>
              </div>
            ) : null}
            {igAvailable && form.igEnabled && igCaptionOpen ? (
              <Field label="Instagram 用の文章（書き換えたいときだけ）" optional htmlFor="gb-post-ig-caption">
                <SaveErrorField names={["igCaption","form.igCaption","ig_caption","caption","form.ig_caption"]}><TextArea density="compact" height="post" id="gb-post-ig-caption" value={form.igCaption} onChange={(e) => set({ igCaption: e.target.value })} disabled={!editable} maxLength={2200} placeholder="空のままなら、上の本文をそのまま使います" aria-describedby="gb-post-ig-caption-count" /></SaveErrorField>
                <span id="gb-post-ig-caption-count" className="sr-only">{`${form.igCaption.length} / 2,200 文字`}</span>
              </Field>
            ) : null}
          </div>
          <div className={styles.editorSide}>
            <PostAppearance tab={previewTab} onTab={setPreviewTab} at={Math.max(0, postImages.findIndex((image) => image.id === selectedImage))} firstRatio={igFirstRatio} storeName={accountName} summary={form.summary} caption={form.igCaption} button={form.kind !== 'offer' && form.ctaType ? CTA_LABELS[form.ctaType] : null}
              googleUrl={form.mediaSourceUrl} instagram={igOn} editable={draftEditable} busy={!canEdit || busy !== null || upload.busy} lockedReason={lockedReason}
              instagramImages={postImages.map((image, index) => index === 0 ? { ...image, url: form.igMediaSourceUrl ?? image.url } : image)}
              onAdjustGoogle={() => adjustCrop('google')} onAdjustInstagram={(index) => index === 0 ? adjustCrop('instagram') : adjustExtra(index - 1)} />
            {igOn && form.igMediaSourceUrl ? <img className="sr-only" src={form.igMediaSourceUrl} alt="" aria-hidden="true" onLoad={(event) => { const { naturalWidth, naturalHeight } = event.currentTarget; setIgFirstRatio(naturalWidth && naturalHeight ? naturalWidth / naturalHeight : null) }} /> : null}
          </div>
        </div>
        {upload.error ? <Notice tone="danger">{upload.error}</Notice> : null}
        {actionError ? <Notice tone="danger">{actionError}</Notice> : null}
        {draftEditable ? (
          <div className={styles.editorFooter}>
            <Button onClick={() => void saveDraft()} lockedReason={lockedReason} disabled={!canEdit || busy !== null || upload.busy} busy={busy === 'save'}>下書きを保存する</Button>
            <div className={styles.formActions}>
              <Button onClick={() => go({ tab: 'posts' })} disabled={busy !== null || upload.busy}>キャンセル</Button>
              <Button variant="primary" onClick={() => void openConfirm()} lockedReason={lockedReason} disabled={!canEdit || busy !== null || upload.busy} busy={busy === 'confirm'} busyLabel="確認中…"><Send aria-hidden className={styles.icon16} />公開内容を確認する</Button>
            </div>
          </div>
        ) : (
          <div className={styles.formActions}></div>
        )}
      </Card>
      <UnsavedLeaveDialog open={leaveTarget !== null} onConfirm={confirmLeave} onCancel={cancelLeave} />
      {picker ? <PostMediaPickerDialog target={picker} accountId={accountId} onClose={() => { setPicker(null); setExtraPick(false) }} onSelect={selectRegisteredMedia}
        many={extraPick ? { max: POST_IMAGE_MAX - 1 - form.igExtras.length, onAdd: selectRegisteredExtras } : undefined} /> : null}
      {crop ? <PostImageCrop key={`${crop.target}-${crop.step?.current ?? 0}`} target={crop.target} source={crop.source} step={crop.both && igOn ? { current: 1, total: 2 } : crop.step} lockedRatio={crop.extra !== undefined && igFirstRatio ? igFirstRatio : undefined} onClose={() => setCrop(null)} onConfirm={confirmCrop} /> : null}
    </></SaveErrorScope>
  )
}

/** 公開前の最終確認（今の画面 jqSak と同じ動き。V8 の絵はまだ無い）。 */
export function PostConfirm({ accountId, id, go }: { accountId: string; id: string; go: GoogleNav }) {
  const saveErrors = useSaveFormErrors()

  const [post, setPost] = useState<GooglePost | null>(null)
  const [igPreview, setIgPreview] = useState<{ filename: string; url: string } | null>(null)
  const [storeName, setStoreName] = useState('')
  const [storeId, setStoreId] = useState('')
  const [writeEnabled, setWriteEnabled] = useState(true)
  const [canPublish, setCanPublish] = useState(false)
  const { allowed: canSend, lockedReason } = useGooglePermission('manager', canPublish)
  const { allowed: canEdit, lockedReason: editReason } = useGooglePermission()
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [checked, setChecked] = useState(false)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState('')
  const [sent, setSent] = useState<{ alreadyPublished: boolean; scheduled?: boolean } | null>(null)
  const loadRequestId = useRef(0)
  const alive = useRef(true)
  const scopeRef = useRef({ accountId, id })
  if (scopeRef.current.accountId !== accountId || scopeRef.current.id !== id) scopeRef.current = { accountId, id }
  const viewScope = scopeRef.current
  const loadedScope = useRef<typeof viewScope | null>(null)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useEffect(() => {
    setChecked(false)
    setSent(null)
    setActionError('')
    setBusy(false)
  }, [accountId, id])

  const load = useCallback(async () => {
    const requestId = ++loadRequestId.current
    setLoading(true)
    setLoadError('')
    try {
      const response = await restaurantGoogleApi.post(accountId, id)
      if (!alive.current || scopeRef.current !== viewScope || requestId !== loadRequestId.current) return
      const instagramMediaId = response.post.instagram?.mediaId
      let nextIgPreview: { filename: string; url: string } | null = null
      if (instagramMediaId && instagramMediaId === response.post.media[0]?.mediaId) {
        nextIgPreview = { filename: response.post.media[0].filename, url: response.post.media[0].sourceUrl }
      } else if (instagramMediaId) {
        const media = await api.media.detail(instagramMediaId, accountId)
        if (!alive.current || scopeRef.current !== viewScope || requestId !== loadRequestId.current) return
        nextIgPreview = media.success ? media.data.item : null
      }
      setPost(response.post)
      loadedScope.current = viewScope
      setIgPreview(nextIgPreview)
      setStoreName(response.store.name)
      setStoreId(response.store.id)
      setWriteEnabled(response.writeEnabled)
      setCanPublish(response.canPublish)
    } catch (err) {
      if (!alive.current || scopeRef.current !== viewScope || requestId !== loadRequestId.current) return
      const fieldFailure = saveErrors.capture(err)

      { if (!fieldFailure)
      setLoadError(errorMessage(err, '投稿を読み込めませんでした。')) }
    } finally {
      if (alive.current && scopeRef.current === viewScope && requestId === loadRequestId.current) setLoading(false)
    }
  }, [accountId, id, saveErrors, viewScope])

  useEffect(() => { void load() }, [load])

  /* Instagram が送信中のあいだは、読み込み中の表示を出さずに投稿だけ読み直す。 */
  const refreshQuietly = useCallback(async () => {
    const requestId = loadRequestId.current
    try {
      const response = await restaurantGoogleApi.post(accountId, id)
      if (!alive.current || scopeRef.current !== viewScope || requestId !== loadRequestId.current) return
      setPost(response.post)
    } catch { /* 次の読み直しに任せる */ }
  }, [accountId, id, viewScope])
  useInstagramSendingRefresh(post?.instagram?.status === 'sending', refreshQuietly)

  const publish = async () => {
    if (scopeRef.current !== viewScope || loadedScope.current !== viewScope || !canSend || !writeEnabled || !checked || busy || !post || post.id !== id || ['published', 'accepted', 'rejected', 'cancelled', 'scheduled'].includes(post.status)) return
    setBusy(true)
    setActionError('')
    try {
      const response = await restaurantGoogleApi.publishPost(accountId, id)
      if (!alive.current || scopeRef.current !== viewScope) return
      setPost(response.post)
      setSent({ alreadyPublished: response.alreadyPublished === true, scheduled: response.scheduled === true })
    } catch (err) {
      if (!alive.current || scopeRef.current !== viewScope) return
      const fieldFailure = saveErrors.capture(err);

      if (err instanceof ApiError && err.status === 502) {
        { if (!fieldFailure)
        setActionError('Googleへの送信結果を確認できませんでした。重複を防ぐため、次に「この内容で予約する」を押したときはGoogle側の状態を照合してから送ります。') }
        await load()
      } else {
        { if (!fieldFailure)
        setActionError(errorMessage(err, 'Googleへの投稿に失敗しました。')) }
      }
    } finally {
      if (alive.current && scopeRef.current === viewScope) setBusy(false)
    }
  }

  const unschedule = async () => {
    if (scopeRef.current !== viewScope || !canSend || busy || !post || post.id !== id || post.status !== 'scheduled') return
    setBusy(true)
    setActionError('')
    try {
      const response = await restaurantGoogleApi.unschedulePost(accountId, id)
      if (!alive.current || scopeRef.current !== viewScope) return
      setPost(response.post)
      setSent(null)
      setChecked(false)
    } catch (err) {
      if (!alive.current || scopeRef.current !== viewScope) return
      setActionError(errorMessage(err, '予約を取り消せませんでした。'))
      await load()
    } finally {
      if (alive.current && scopeRef.current === viewScope) setBusy(false)
    }
  }

  if (loading) return <SaveErrorScope errors={saveErrors}><div className={styles.stateBox}><ListState kind="loading" title="投稿を読み込んでいます" /></div></SaveErrorScope>
  if (loadError || !post) return <SaveErrorScope errors={saveErrors}><ListState kind="error" title="投稿を表示できませんでした" description={loadError} onRetry={() => load()} /></SaveErrorScope>

  const done = post.status === 'published' || post.status === 'accepted' || post.status === 'rejected'
  const reserved = post.status === 'scheduled'
  const publishWhen = post.publishMode === 'scheduled' && post.publishAt ? `${formatStampFull(post.publishAt)}（日本時間）` : '今すぐ（日本時間）'
  const canPress = loadedScope.current === viewScope && post.id === id && canSend && writeEnabled && checked && !busy && !done && !reserved && post.status !== 'cancelled'

  return (
    <SaveErrorScope errors={saveErrors}><Card appearance="outlined" layout="vertical" padding="default" gap="normal" data-design-node="jqSak">
      <SectionHeader size="small" title={<>{done ? 'この投稿をGoogleに送信しました' : reserved ? 'この投稿を予約しました' : 'この投稿を予約しますか？'}</>} />
      <p className={styles.muted}>Googleに公開される内容と日時を確認してください。</p>
      <OperationTargetSummary accounts={[{ id: accountId }]} store={{ id: storeId, name: storeName }} />
      {sent ? <Notice tone="success">{sent.scheduled ? `予約しました。${publishWhen}に公開します。` : sent.alreadyPublished ? 'この内容はすでにGoogleに届いていました。送信はしていません。' : post.status === 'published' ? 'Googleに投稿を送信し、公開を確認しました。' : 'Googleに投稿を送信しました。反映を確認できるまで「審査中」と表示します。'}</Notice> : null}
      {post.status === 'rejected' ? <Notice tone="danger">Googleの審査で公開されませんでした。{canEdit ? '内容を見直して作り直してください。' : '管理者に内容の確認を依頼してください。'}</Notice> : null}
      {post.status === 'pending_confirm' && !sent ? <Notice tone="warn">前回の送信結果を確認できていません。{canSend && writeEnabled ? '「この内容で予約する」を押すと、先にGoogle側の状態を照合してから送信します。' : 'Google側の状態を確認してください。'}</Notice> : null}
      {!writeEnabled ? <Notice tone="warn">この環境ではGoogleへの投稿が許可されていません。内容の確認まではできます。</Notice> : null}
      {writeEnabled && !canPublish ? <Notice tone="warn">Googleへの投稿は店舗管理者以上が行います。この下書きは保存されているので、管理者が確認して投稿できます。</Notice> : null}
      {post.instagram?.status === 'failed' ? <Notice tone="warn">{`Instagram へは出せませんでした${post.instagram.error ? `（${post.instagram.error}）` : ''}。Google への公開はそのまま残っています。${canSend ? '投稿一覧の「…」から「Instagram へ再送」でもう一度送れます。' : '管理者に確認を依頼してください。'}`}</Notice> : null}
      {actionError ? <Notice tone="danger">{actionError}</Notice> : null}
      <dl className={styles.facts}>
        <div className={styles.factRow}><dt className={styles.factKey}>投稿先</dt><dd className={styles.factValue}>{storeName}</dd></div>
        <div className={styles.factRow}><dt className={styles.factKey}>種類</dt><dd className={styles.factValue}>{KIND_LABELS[post.kind]}</dd></div>
        <div className={styles.factRow}><dt className={styles.factKey}>公開予定</dt><dd className={styles.factValue}>{publishWhen}</dd></div>
        {post.cta ? <div className={styles.factRow}><dt className={styles.factKey}>ボタン</dt><dd className={styles.factValue}>{`${CTA_LABELS[post.cta.type]}${post.cta.url ? ` → ${post.cta.url}` : ''}`}</dd></div> : null}
        {post.media[0] ? <div className={styles.factRow}><dt className={styles.factKey}>Google画像</dt><dd className={styles.factValue}><div className={styles.confirmImage}><div className={`${styles.confirmThumb} ${styles.confirmThumbGoogle}`}><img src={post.media[0].sourceUrl} alt="Google用画像" /></div><div><strong>Google ビジネス ・4:3</strong><span>{post.media[0].filename}</span>{post.status === 'draft' ? <div className={styles.confirmImageLinks}><Button variant="text" lockedReason={editReason} disabled={!canEdit || busy} onClick={() => { if (canEdit && !busy) go({ tab: 'posts', view: 'edit', id }) }}>画像を変更</Button><Button variant="text" lockedReason={editReason} disabled={!canEdit || busy} onClick={() => { if (canEdit && !busy) go({ tab: 'posts', view: 'edit', id, adjust: 'google' }) }}>切り取りを調整</Button></div> : null}</div></div></dd></div> : null}
        {post.instagram ? <div className={styles.factRow}><dt className={styles.factKey}>Instagram</dt><dd className={styles.factValue}>{instagramFact(post.instagram)}</dd></div> : null}
        {post.instagram?.enabled ? <div className={styles.factRow}><dt className={styles.factKey}>Instagram本文</dt><dd className={styles.factValue}>{post.instagram.caption || post.summary}</dd></div> : null}
        {post.instagram?.enabled && igPreview ? <div className={styles.factRow}><dt className={styles.factKey}>Instagram画像</dt><dd className={styles.factValue}><div className={styles.confirmImage}><div className={`${styles.confirmThumb} ${styles.confirmThumbInstagram}`}><img src={igPreview.url} alt="Instagram用画像" /></div><div><strong>Instagram</strong><span>{igPreview.filename}</span>{post.instagram.extraMedia?.length ? <span>{`ほか ${post.instagram.extraMedia.length} 枚（合わせて ${post.instagram.extraMedia.length + 1} 枚を1つの投稿で出します）`}</span> : null}{post.status === 'draft' ? <div className={styles.confirmImageLinks}><Button variant="text" lockedReason={editReason} disabled={!canEdit || busy} onClick={() => { if (canEdit && !busy) go({ tab: 'posts', view: 'edit', id }) }}>画像を変更</Button><Button variant="text" lockedReason={editReason} disabled={!canEdit || busy} onClick={() => { if (canEdit && !busy) go({ tab: 'posts', view: 'edit', id, adjust: 'instagram' }) }}>切り取りを調整</Button></div> : null}</div></div></dd></div> : null}
      </dl>
      {post.title ? <SectionHeader size="small" title={post.title} /> : null}
      <p className={styles.preText}>{post.summary}</p>
      {reserved ? (
        <div className={styles.formActions}>
          <Button widthReserve="idle" onClick={() => unschedule()} lockedReason={lockedReason} disabled={!canSend || busy} busy={busy} busyLabel="取り消し中…">予約を取り消す</Button>
        </div>
      ) : !done && post.status !== 'cancelled' ? (
        <>
          <SaveErrorField names={["checked"]}><Checkbox checked={checked} onCheckedChange={setChecked}>公開先・本文・画像・切り取り位置・日時を確認しました</Checkbox></SaveErrorField>
          <p className={styles.grayNote}>予約後も編集・取消できます。送信後はGoogleとInstagramの状態を確認できます。</p>
          <div className={styles.formActions}>
            <Button lockedReason={editReason} onClick={() => { if (canEdit && !busy) go({ tab: 'posts', view: 'edit', id }) }} disabled={!canEdit || busy}>修正する</Button>
            <Button variant="primary" widthReserve="idle" onClick={() => publish()} lockedReason={lockedReason} disabled={!canPress} busy={busy} busyLabel="送信中…">この内容で予約する</Button>
          </div>
        </>
      ) : (
        <div className={styles.formActions}></div>
      )}
    </Card></SaveErrorScope>
  )
}
