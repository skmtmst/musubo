'use client'

import { knownValue } from '@/lib/known-value'

import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { Folder, MediaItem } from '@line-crm/shared'
import { FileText, ImageOff, Music, Plus, Video } from 'lucide-react'
import { api } from '@/lib/api'
import { describeApiFailure } from '@/components/shared/api-error-message'
import Button from '@/components/shared/button'
import Checkbox from '@/components/shared/checkbox'
import FolderPanel, { type FolderPanelRow } from '@/components/shared/folder-panel'
import FolderSelect from '@/components/shared/folder-select'
import ListState from '@/components/shared/list-state'
import SearchField from '@/components/shared/search-field'
import Select from '@/components/shared/select'
import { formatNumber } from '@/lib/format'
import { EntityPickerWindow } from './entity-picker'
import picker from './entity-picker.module.css'
import { uploadToMediaLibrary } from './media-library-upload'
import shell from './source-picker-dialog.module.css'
import useNarrow from './use-picker-narrow'
import styles from './media-picker-dialog.module.css'

/** 1回に読む候補数。「続きを読み込む」で同じ数ずつ足す。 */
export const MEDIA_PICKER_PAGE_SIZE = 20

const KIND_LABEL: Record<MediaItem['kind'], string> = { image: '画像', video: '動画', audio: '音声', file: 'ファイル' }
const KIND_ACCEPT: Record<MediaItem['kind'], string> = {
  image: 'image/jpeg,image/png',
  video: 'video/mp4',
  audio: 'audio/mp4,audio/x-m4a,.m4a',
  file: '',
}
const KIND_ICON = { video: Video, audio: Music, file: FileText } as const

/** 左の列の「よく使う」「すべて」「未分類」の値。未分類は一覧のAPIと同じ値。 */
const FREQUENT = '__frequent__'
const ALL = ''
const UNFILED = '__ungrouped__'
/** フォルダの数がこれを超える店では、フォルダごとの件数を数えない。 */
const COUNTED_FOLDER_LIMIT = 24

type Sort = 'newest' | 'oldest' | 'name'
const SORT_OPTIONS: Array<{ value: Sort; label: string }> = [
  { value: 'newest', label: '並び：新しい順' },
  { value: 'oldest', label: '並び：古い順' },
  { value: 'name', label: '並び：名前順' },
]

type Phase = 'loading' | 'ready' | 'empty' | 'error'

/** まとめて選ぶ形（コースの写真など）。渡さなければ1つだけ選ぶ。 */
export type MediaPickerMultiple = {
  /** いまから足せる数。 */
  max: number
  /** 窓の下の「選んだ ◯ / △枚」の分母。省くと max。 */
  limit?: number
  /** すでに入っているメディア。印を付けたまま選べなくする。 */
  existing?: readonly string[]
  /** 窓の中で足したファイルを使えるか確かめる。理由を返すと選ばず、この窓では選べなくする。 */
  checkAdded?: (item: MediaItem) => Promise<string | null>
  onConfirm: (items: MediaItem[]) => void
}

function Thumbnail({ item, accountId }: { item: MediaItem; accountId: string }) {
  const [unavailable, setUnavailable] = useState(false)
  if (item.kind !== 'image') {
    const Icon = knownValue(KIND_ICON, item.kind, FileText)
    return <span className={styles.placeholder}><Icon size={24} aria-hidden="true" /></span>
  }
  return unavailable
    ? <span className={styles.placeholder}><ImageOff size={24} aria-label="画像を表示できません" /></span>
    // アカウント認証つきの画像をブラウザーで読む。
    // eslint-disable-next-line @next/next/no-img-element
    : <img className={styles.thumbnail} src={api.media.contentUrl(item.id, accountId)} alt="" onError={() => setUnavailable(true)} />
}

/**
 * 登録メディアを別の機能から選ぶ共通の窓（N-193 / N-205。2026-12-07 に選ぶ窓の形へそろえた）。
 *
 * - 選ぶ窓（幅640）の形。左にフォルダ（よく使う・すべて・各フォルダ・未分類）、右に検索・並び・候補。
 * - 候補を選ぶ間は仮の選択。下の主ボタンで決めたときだけ呼ぶ側へ返す。
 * - 新しいファイルは窓の中の［＋ ファイルから追加］で登録メディアへ入れ、そのまま選べる。
 *   入れ先は、その時に開いているフォルダ（よく使う・すべて・未分類のときは未分類）。
 * - 「よく使う」は、使われている数の多い順に並べる。
 * - アカウントを切り替えたあとに遅れて届いた古い応答は捨てる。別アカウントの候補も出さない
 *   （共有メディア lineAccountId=null はどのアカウントでも使えるので残す）。
 */
export default function MediaPickerDialog({
  open,
  accountId,
  kind,
  title = '登録メディアを選ぶ',
  description,
  accountOnly = false,
  onClose,
  onSelect,
  multiple,
  disabled,
  lockedReason,
  canSelectNow,
}: {
  open: boolean
  accountId: string | null
  /** 絞り込む種別。未指定なら全部並べる。 */
  kind?: MediaItem['kind']
  title?: string
  description?: string
  /** 写真など、共有メディアを認めない保存先では選択肢も同じ境界へ絞る。 */
  accountOnly?: boolean
  onClose: () => void
  /** 1つ選んで決めたとき。`multiple` を渡した窓では呼ばない。 */
  onSelect?: (item: MediaItem) => void
  multiple?: MediaPickerMultiple
  /** 本人未確定時などは理由を出さず決める操作だけを止め、読む操作は残す。 */
  disabled?: boolean
  lockedReason?: string
  /** 決める直前に確かめる。失効した処理を再開しないleaseを渡す。 */
  canSelectNow?: () => boolean
}) {
  const id = useId()
  const [panelRef, narrow] = useNarrow(560)
  /** いま有効な要求。開き直し・切替・検索で番号を進め、遅れた応答を捨てる。 */
  const requestRef = useRef(0)
  const [query, setQuery] = useState('')
  const [folder, setFolder] = useState(ALL)
  const [sort, setSort] = useState<Sort>('newest')
  const [items, setItems] = useState<MediaItem[]>([])
  const [total, setTotal] = useState(0)
  const [phase, setPhase] = useState<Phase>('loading')
  const [loadingMore, setLoadingMore] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)
  const [folders, setFolders] = useState<Folder[]>([])
  const [counts, setCounts] = useState<Record<string, number>>({})
  const [picked, setPicked] = useState<MediaItem[]>([])
  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState('')
  /** 足したが、まだ使えないと分かったもの（検査中など）。 */
  const [held, setHeld] = useState<string[]>([])
  const fileRef = useRef<HTMLInputElement>(null)
  const active = useRef(true)
  useEffect(() => { active.current = true; return () => { active.current = false } }, [])

  const existing = useMemo(() => new Set(multiple?.existing ?? []), [multiple?.existing])
  const max = multiple ? Math.max(0, multiple.max) : 1
  const blocked = Boolean(disabled || canSelectNow?.() === false)
  const permitted = () => !disabled && !lockedReason && canSelectNow?.() !== false

  // 開き直すたびに前の状態を捨てる。古い候補が一瞬見えるのを防ぐ。
  useEffect(() => {
    if (!open) return
    requestRef.current += 1
    setQuery('')
    setFolder(ALL)
    setSort('newest')
    setItems([])
    setTotal(0)
    setPicked([])
    setHeld([])
    setUploadError('')
    setPhase('loading')
  }, [open, accountId])

  // フォルダと件数。読めなくても候補は選べる（列は「すべて」だけになる）。
  useEffect(() => {
    if (!open || !accountId) { setFolders([]); setCounts({}); return }
    let current = true
    const account = accountId
    const count = (folderId?: string) => Promise.resolve().then(() => api.media.list(account, { kind, folderId, limit: 1 }))
      .then((response) => (response.success ? response.data.total : null)).catch(() => null)
    void Promise.resolve().then(() => api.folders.list('media', account)).then(async (response) => {
      if (!current || !response.success) return
      setFolders(response.data)
      // フォルダを使っていない店では、件数のための読み込みをしない。
      if (response.data.length === 0) { setCounts({}); return }
      const targets = response.data.length > COUNTED_FOLDER_LIMIT ? [] : response.data.map((item) => item.id)
      const totals = await Promise.all([count(), count(UNFILED), ...targets.map((folderId) => count(folderId))])
      if (!current) return
      const next: Record<string, number> = {}
      ;[ALL, UNFILED, ...targets].forEach((key, index) => { const value = totals[index]; if (value != null) next[key] = value })
      setCounts(next)
    }).catch(() => undefined)
    return () => { current = false }
  }, [open, accountId, kind, reloadKey])

  const params = (offset: number) => ({
    kind,
    query: query || undefined,
    folderId: folder === ALL || folder === FREQUENT ? undefined : folder,
    sort: folder === FREQUENT ? 'usage' as const : sort,
    limit: MEDIA_PICKER_PAGE_SIZE,
    offset,
  })
  const scoped = (list: MediaItem[], account: string) => list.filter(
    (item) => !item.archivedAt && (item.lineAccountId === account || (!accountOnly && item.lineAccountId == null)),
  )

  useEffect(() => {
    if (!open) return
    if (!accountId) {
      requestRef.current += 1
      setItems([])
      setTotal(0)
      setPhase('empty')
      return
    }
    const request = ++requestRef.current
    const requestedAccount = accountId
    setPhase('loading')
    setLoadingMore(false)
    api.media.list(requestedAccount, params(0)).then((response) => {
      if (requestRef.current !== request) return
      if (!response.success) { setPhase('error'); return }
      // 別アカウントの候補は出さない。共有（null）はどのアカウントでも使える。
      const next = scoped(response.data.items, requestedAccount)
      setItems(next)
      setTotal(response.data.total)
      setPhase(next.length === 0 ? 'empty' : 'ready')
    }).catch(() => {
      if (requestRef.current !== request) return
      setPhase('error')
    })
    // params は下の依存（kind・query・folder・sort）から作る。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, accountId, accountOnly, kind, query, folder, sort, reloadKey])

  const loadMore = () => {
    if (!accountId || loadingMore || phase !== 'ready') return
    const request = requestRef.current
    const requestedAccount = accountId
    setLoadingMore(true)
    api.media.list(requestedAccount, params(items.length)).then((response) => {
      if (requestRef.current !== request) return
      setLoadingMore(false)
      if (!response.success) return
      const next = scoped(response.data.items, requestedAccount)
      setItems((current) => [...current, ...next.filter((item) => !current.some((existingItem) => existingItem.id === item.id))])
      setTotal(response.data.total)
    }).catch(() => { if (requestRef.current === request) setLoadingMore(false) })
  }

  const toggle = (item: MediaItem) => {
    if (existing.has(item.id) || held.includes(item.id)) return
    setPicked((current) => {
      if (current.some((value) => value.id === item.id)) return current.filter((value) => value.id !== item.id)
      if (!multiple) return [item]
      return current.length < max ? [...current, item] : current
    })
  }

  const addFiles = async (files: File[]) => {
    if (!accountId || uploading || files.length === 0 || !permitted()) return
    const room = multiple ? Math.max(0, max - picked.length) : 1
    const targets = files.slice(0, Math.max(1, room))
    const folderId = folder === ALL || folder === FREQUENT || folder === UNFILED ? null : folder
    setUploading(true)
    setUploadError('')
    const added: MediaItem[] = []
    let failure = ''
    let registered = false
    for (const file of targets) {
      try {
        const expected = kind ?? (file.type.startsWith('image/') ? 'image' : file.type.startsWith('video/') ? 'video' : file.type.startsWith('audio/') ? 'audio' : 'file')
        const result = await uploadToMediaLibrary(file, accountId, expected, undefined, canSelectNow, folderId)
        registered = true
        const reason = multiple?.checkAdded ? await multiple.checkAdded(result.item) : null
        if (reason) { failure = reason; if (active.current) setHeld((current) => [...current, result.item.id]) }
        else added.push(result.item)
      } catch (error) {
        failure = describeApiFailure(error, 'ファイルの追加')
      }
    }
    if (!active.current) return
    setUploading(false)
    if (failure) setUploadError(failure)
    if (!registered) return
    setQuery('')
    setSort('newest')
    setReloadKey((key) => key + 1)
    if (added.length === 0) return
    setPicked((current) => {
      if (!multiple) return [added[added.length - 1]]
      return [...current, ...added.filter((item) => !current.some((value) => value.id === item.id))].slice(0, max)
    })
  }

  if (!open) return null

  const folderRows: FolderPanelRow[] = [
    { id: FREQUENT, label: 'よく使う', kind: 'frequent', count: null },
    { id: ALL, label: 'すべて', kind: 'all', count: counts[ALL] ?? null },
    ...folders.map((item) => ({ id: item.id, label: item.name, kind: 'folder' as const, color: item.color ?? null, count: counts[item.id] ?? null })),
    { id: UNFILED, label: '未分類', kind: 'unfiled', count: counts[UNFILED] ?? null },
  ]
  const noun = kind ? KIND_LABEL[kind] : 'メディア'
  const confirmLabel = multiple ? (picked.length ? `${formatNumber(picked.length)}枚を追加` : '写真を追加') : `この${noun}を使う`
  const selectionText = multiple
    ? `選んだ ${formatNumber((multiple.limit ?? max) - max + picked.length)} / ${formatNumber(multiple.limit ?? max)}枚`
    : picked.length ? '1つ選んでいます' : 'まだ選んでいません'
  const confirm = () => {
    if (!permitted() || picked.length === 0) return
    if (multiple) multiple.onConfirm(picked)
    else onSelect?.(picked[0])
  }
  const full = Boolean(multiple) && picked.length >= max

  return (
    <EntityPickerWindow
      title={title}
      description={description}
      busy={uploading}
      error={uploadError || undefined}
      onCancel={onClose}
      initialFocusId={`${id}-search`}
      footer={<>
        <div className={picker.tpFootLead}><span className={picker.selection}>{selectionText}</span></div>
        <div className={picker.tpFootActions}>
          <Button disabled={uploading} onClick={onClose}>キャンセル</Button>
          <Button variant="primary" widthReserve="idle" lockedReason={lockedReason} disabled={uploading || picked.length === 0 || blocked}
            title={lockedReason || picked.length ? undefined : '候補を選んでください。'} onClick={confirm}>{confirmLabel}</Button>
        </div>
      </>}
    >
      <div ref={panelRef} className={`${shell.body} ${picker.singleBody}`} data-qa-media-picker>
        {accountId && !narrow ? <div className={shell.folders}>
          <FolderPanel readOnly reserveCreateSpace={false} headingAfterAll disabled={uploading} rows={folderRows} activeId={folder} onSelect={setFolder} />
        </div> : null}
        <section className={picker.tpList} aria-label="候補の一覧">
          <SearchField id={`${id}-search`} aria-label="ファイル名で探す" placeholder="ファイル名で探す" value={query} onChange={(value) => setQuery(value.trim())} onClear={() => setQuery('')} />
          {accountId && narrow ? <FolderSelect aria-label="フォルダ" size="full" value={folder === FREQUENT ? ALL : folder}
            allOption={{ value: ALL, label: 'すべて' }} unfiled={{ value: UNFILED, label: '未分類' }}
            folders={folders.map((item) => ({ value: item.id, label: item.name, color: item.color ?? null }))} onChange={setFolder} /> : null}
          <div className={styles.tools}>
            <Select aria-label="並び" value={folder === FREQUENT ? 'usage' : sort} disabled={folder === FREQUENT || !accountId}
              options={folder === FREQUENT ? [{ value: 'usage', label: '並び：よく使う順' }] : SORT_OPTIONS}
              onChange={(value) => setSort(value === 'oldest' || value === 'name' ? value : 'newest')} />
            {accountId ? <>
              <input ref={fileRef} type="file" hidden aria-label="登録メディアへ追加するファイル" accept={kind ? KIND_ACCEPT[kind] || undefined : undefined} multiple={Boolean(multiple)}
                onChange={(event) => { const files = [...(event.target.files ?? [])]; event.target.value = ''; void addFiles(files) }} />
              <Button size="compact" busy={uploading} lockedReason={lockedReason} disabled={uploading || blocked || full}
                onClick={() => { if (permitted()) fileRef.current?.click() }}><Plus size={16} aria-hidden="true" />ファイルから追加</Button>
            </> : null}
          </div>
          {phase === 'loading' ? (
            <ListState kind="loading" title="メディアを読み込んでいます" />
          ) : phase === 'error' ? (
            <ListState kind="error" title="メディアを読み込めませんでした" description="通信状態を確認して、もう一度お試しください。" onRetry={() => setReloadKey((key) => key + 1)} />
          ) : phase === 'empty' ? (
            <ListState
              kind="empty"
              title={accountId ? (query ? `「${query}」に合うメディアが見つかりませんでした` : folder === ALL || folder === FREQUENT ? '選べるメディアがまだありません' : 'このフォルダにはメディアがありません') : 'LINE公式アカウントを選んでください'}
            />
          ) : (
            <>
              <ul className={styles.grid} aria-label="メディア候補">
                {items.map((item) => {
                  const added = existing.has(item.id)
                  const selected = picked.some((value) => value.id === item.id)
                  return <li key={item.id} className={styles.tile} data-selected={selected || added || undefined}>
                    <label className={styles.tileLabel}>
                      <span className={styles.frame}>{accountId ? <Thumbnail item={item} accountId={accountId} /> : null}</span>
                      <span className={styles.name}>
                        <Checkbox aria-label={item.filename} checked={selected || added} disabled={uploading || added || held.includes(item.id) || (!selected && full)} onCheckedChange={() => toggle(item)} />
                        <span className={styles.filename} title={item.filename}>{item.filename}</span>
                      </span>
                    </label>
                  </li>
                })}
              </ul>
              <div className={shell.more}>
                <span>{`${formatNumber(total)}件中 1〜${formatNumber(items.length)}件`}</span>
                {items.length < total ? <Button size="compact" busy={loadingMore} disabled={loadingMore} onClick={loadMore}>続きを読み込む</Button> : null}
              </div>
            </>
          )}
        </section>
      </div>
    </EntityPickerWindow>
  )
}
