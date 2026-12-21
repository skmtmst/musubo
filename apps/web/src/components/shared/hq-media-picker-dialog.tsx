'use client'

import { useEffect, useId, useRef, useState } from 'react'
import type { MediaItem } from '@line-crm/shared'
import { ImageOff, Plus } from 'lucide-react'
import { hqMediaApi, readFileAsDataUrl, type HqMediaFolder, type HqMediaItem } from '@/lib/hq-media-api'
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
import shell from './source-picker-dialog.module.css'
import useNarrow from './use-picker-narrow'
import styles from './media-picker-dialog.module.css'

/** 1回に読む候補数。店の窓（MEDIA_PICKER_PAGE_SIZE）とそろえる。 */
export const HQ_MEDIA_PICKER_PAGE_SIZE = 20

const FREQUENT = '__frequent__'
const ALL = 'all'
const UNFILED = 'none'
type Sort = 'newest' | 'oldest' | 'name'
const SORT_OPTIONS: Array<{ value: Sort; label: string }> = [
  { value: 'newest', label: '並び：新しい順' },
  { value: 'oldest', label: '並び：古い順' },
  { value: 'name', label: '並び：名前順' },
]
type Phase = 'loading' | 'ready' | 'empty' | 'error'

/** 送る画面が受け取る形（店の登録メディアと同じ）。 */
export function hqMediaAsMediaItem(item: HqMediaItem): MediaItem {
  return {
    id: item.id, lineAccountId: null, folderId: item.folderId, kind: item.kind, filename: item.filename, mimeType: item.mimeType,
    sizeBytes: item.sizeBytes, width: item.width, height: item.height, durationMs: null, url: item.url, uploadedBy: null,
    createdAt: item.createdAt, archivedAt: item.archivedAt,
  }
}

function Thumbnail({ item }: { item: HqMediaItem }) {
  const [unavailable, setUnavailable] = useState(false)
  return unavailable
    ? <span className={styles.placeholder}><ImageOff size={24} aria-label="画像を表示できません" /></span>
    // 統括の登録メディアは公開URL（LINEが読むもの）をそのまま見せる。
    // eslint-disable-next-line @next/next/no-img-element
    : <img className={styles.thumbnail} src={item.url} alt="" onError={() => setUnavailable(true)} />
}

/**
 * 統括の画面（一括配信など）で、統括の登録メディアから画像を選ぶ窓（Pen 1216-t01-hq-media v05 ④-2）。
 *
 * 店の窓（media-picker-dialog）と同じ形。左にフォルダ（よく使う・すべて・各フォルダ・未分類）、右に検索・並び・候補。
 * 「よく使う」は配ったアカウントの多い順。［＋ ファイルから追加］は、開いているフォルダ（よく使う・すべて・未分類なら未分類）へ入れる。
 * 統括の登録メディアに入れられるのは画像だけなので、画像の欄でだけ使う。
 */
export default function HqMediaPickerDialog({ open, title = '登録メディアを選ぶ', onClose, onSelect, disabled }: {
  open: boolean
  title?: string
  onClose: () => void
  onSelect: (item: MediaItem) => void
  disabled?: boolean
}) {
  const id = useId()
  const [panelRef, narrow] = useNarrow(560)
  const requestRef = useRef(0)
  const [query, setQuery] = useState('')
  const [folder, setFolder] = useState(ALL)
  const [sort, setSort] = useState<Sort>('newest')
  const [items, setItems] = useState<HqMediaItem[]>([])
  const [total, setTotal] = useState(0)
  const [phase, setPhase] = useState<Phase>('loading')
  const [loadingMore, setLoadingMore] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)
  const [folders, setFolders] = useState<HqMediaFolder[]>([])
  const [counts, setCounts] = useState<Record<string, number>>({})
  const [picked, setPicked] = useState<HqMediaItem | null>(null)
  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)
  const active = useRef(true)
  useEffect(() => { active.current = true; return () => { active.current = false } }, [])

  useEffect(() => {
    if (!open) return
    requestRef.current += 1
    setQuery(''); setFolder(ALL); setSort('newest'); setItems([]); setTotal(0); setPicked(null); setUploadError(''); setPhase('loading')
  }, [open])

  // フォルダと数。読めなくても候補は選べる（列は「すべて」だけになる）。
  useEffect(() => {
    if (!open) return
    let current = true
    void Promise.resolve().then(() => hqMediaApi.summary()).then((response) => {
      if (!current || !response.success) return
      setFolders(response.data.folders)
      setCounts({ [ALL]: response.data.kindTotals.image, [UNFILED]: response.data.ungroupedCount, ...Object.fromEntries(response.data.folders.map((row) => [row.id, row.count])) })
    }).catch(() => undefined)
    return () => { current = false }
  }, [open, reloadKey])

  const params = (offset: number) => ({
    kind: 'image' as const,
    q: query || undefined,
    folder: folder === FREQUENT ? ALL : folder,
    sort: folder === FREQUENT ? 'usage' as const : sort,
    limit: HQ_MEDIA_PICKER_PAGE_SIZE,
    offset,
  })

  useEffect(() => {
    if (!open) return
    const request = ++requestRef.current
    setPhase('loading')
    setLoadingMore(false)
    hqMediaApi.list(params(0)).then((response) => {
      if (requestRef.current !== request) return
      if (!response.success) { setPhase('error'); return }
      setItems(response.data.items)
      setTotal(response.data.total)
      setPhase(response.data.items.length === 0 ? 'empty' : 'ready')
    }).catch(() => { if (requestRef.current === request) setPhase('error') })
    // params は下の依存（query・folder・sort）から作る。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, query, folder, sort, reloadKey])

  const loadMore = () => {
    if (loadingMore || phase !== 'ready') return
    const request = requestRef.current
    setLoadingMore(true)
    hqMediaApi.list(params(items.length)).then((response) => {
      if (requestRef.current !== request) return
      setLoadingMore(false)
      if (!response.success) return
      setItems((current) => [...current, ...response.data.items.filter((item) => !current.some((value) => value.id === item.id))])
      setTotal(response.data.total)
    }).catch(() => { if (requestRef.current === request) setLoadingMore(false) })
  }

  const addFile = async (file: File | undefined) => {
    if (!file || uploading || disabled) return
    if (!['image/png', 'image/jpeg'].includes(file.type)) { setUploadError('PNG・JPEG の画像を選んでください。'); return }
    if (file.size > 10 * 1024 * 1024) { setUploadError('1ファイル10メガバイト以内の画像を選んでください。'); return }
    const folderId = folder === ALL || folder === FREQUENT || folder === UNFILED ? null : folder
    setUploading(true)
    setUploadError('')
    try {
      const result = await hqMediaApi.upload({ filename: file.name, data: await readFileAsDataUrl(file), folderId })
      if (!active.current) return
      if (!result.success) throw new Error('ファイルを追加できませんでした。')
      setQuery(''); setSort('newest'); setReloadKey((key) => key + 1); setPicked(result.data)
    } catch (error) {
      if (active.current) setUploadError(describeApiFailure(error, 'ファイルの追加'))
    } finally {
      if (active.current) setUploading(false)
    }
  }

  if (!open) return null

  const folderRows: FolderPanelRow[] = [
    { id: FREQUENT, label: 'よく使う', kind: 'frequent', count: null },
    { id: ALL, label: 'すべて', kind: 'all', count: counts[ALL] ?? null },
    ...folders.map((item) => ({ id: item.id, label: item.name, kind: 'folder' as const, color: item.color ?? null, count: counts[item.id] ?? null })),
    { id: UNFILED, label: '未分類', kind: 'unfiled', count: counts[UNFILED] ?? null },
  ]
  const confirm = () => { if (picked && !disabled) onSelect(hqMediaAsMediaItem(picked)) }

  return (
    <EntityPickerWindow
      title={title}
      busy={uploading}
      error={uploadError || undefined}
      onCancel={onClose}
      initialFocusId={`${id}-search`}
      footer={<>
        <div className={picker.tpFootLead}><span className={picker.selection}>{picked ? '1つ選んでいます' : 'まだ選んでいません'}</span></div>
        <div className={picker.tpFootActions}>
          <Button disabled={uploading} onClick={onClose}>キャンセル</Button>
          <Button variant="primary" widthReserve="idle" disabled={uploading || !picked || disabled}
            title={picked ? undefined : '候補を選んでください。'} onClick={confirm}>この画像を使う</Button>
        </div>
      </>}
    >
      <div ref={panelRef} className={`${shell.body} ${picker.singleBody}`} data-qa-media-picker data-qa-hq-media-picker>
        {!narrow ? <div className={shell.folders}>
          <FolderPanel readOnly reserveCreateSpace={false} headingAfterAll disabled={uploading} rows={folderRows} activeId={folder} onSelect={setFolder} />
        </div> : null}
        <section className={picker.tpList} aria-label="候補の一覧">
          <SearchField id={`${id}-search`} aria-label="ファイル名で探す" placeholder="ファイル名で探す" value={query} onChange={(value) => setQuery(value.trim())} onClear={() => setQuery('')} />
          {narrow ? <FolderSelect aria-label="フォルダ" size="full" value={folder === FREQUENT ? ALL : folder}
            allOption={{ value: ALL, label: 'すべて' }} unfiled={{ value: UNFILED, label: '未分類' }}
            folders={folders.map((item) => ({ value: item.id, label: item.name, color: item.color ?? null }))} onChange={setFolder} /> : null}
          <div className={styles.tools}>
            <Select aria-label="並び" value={folder === FREQUENT ? 'usage' : sort} disabled={folder === FREQUENT}
              options={folder === FREQUENT ? [{ value: 'usage', label: '並び：よく使う順' }] : SORT_OPTIONS}
              onChange={(value) => setSort(value === 'oldest' || value === 'name' ? value : 'newest')} />
            <input ref={fileRef} type="file" hidden aria-label="登録メディアへ追加するファイル" accept="image/jpeg,image/png"
              onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; void addFile(file) }} />
            <Button size="compact" busy={uploading} disabled={uploading || disabled} onClick={() => fileRef.current?.click()}><Plus size={16} aria-hidden="true" />ファイルから追加</Button>
          </div>
          {phase === 'loading' ? (
            <ListState kind="loading" title="メディアを読み込んでいます" />
          ) : phase === 'error' ? (
            <ListState kind="error" title="メディアを読み込めませんでした" description="通信状態を確認して、もう一度お試しください。" onRetry={() => setReloadKey((key) => key + 1)} />
          ) : phase === 'empty' ? (
            <ListState kind="empty" title={query ? `「${query}」に合うメディアが見つかりませんでした` : folder === ALL || folder === FREQUENT ? '選べるメディアがまだありません' : 'このフォルダにはメディアがありません'} />
          ) : (
            <>
              <ul className={styles.grid} aria-label="メディア候補">
                {items.map((item) => {
                  const selected = picked?.id === item.id
                  return <li key={item.id} className={styles.tile} data-selected={selected || undefined}>
                    <label className={styles.tileLabel}>
                      <span className={styles.frame}><Thumbnail item={item} /></span>
                      <span className={styles.name}>
                        <Checkbox aria-label={item.filename} checked={selected} disabled={uploading} onCheckedChange={() => setPicked(selected ? null : item)} />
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
