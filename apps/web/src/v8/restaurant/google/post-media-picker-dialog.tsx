'use client'

import { useEffect, useRef, useState } from 'react'
import type { MediaItem } from '@line-crm/shared'
import { api, ApiError } from '@/lib/api'
import Button from '@/components/shared/button'
import Dialog, { DialogActions } from '@/components/shared/dialog'
import ListState from '@/components/shared/list-state'
import MediaPickTile, { MediaPickTiles } from '@/components/shared/media-pick-tile'
import Notice from '@/components/shared/notice'
import Pagination from '@/components/shared/pagination'
import { TextField } from '@/components/shared/text-field'
import { errorMessage } from './format'
import type { CropTarget } from './post-image-crop'
import styles from './post-media-picker-dialog.module.css'

const PAGE_SIZE = 20
const DATE_FORMAT = new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit' })

function registeredAt(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '—' : DATE_FORMAT.format(date)
}

type MediaLoadState =
  | { accountId: string; status: 'loading' }
  | { accountId: string; status: 'ready'; items: MediaItem[]; total: number }
  | { accountId: string; status: 'error'; error: string }

export function PostMediaPickerDialog({ target, accountId, onClose, onSelect, many }: {
  target: CropTarget
  accountId: string
  onClose: () => void
  onSelect: (item: MediaItem) => Promise<void>
  /** 何枚もまとめて選ぶ（2枚目からの画像）。押した順に番号が付き、下のボタンで足す。 */
  many?: { max: number; onAdd: (items: MediaItem[]) => Promise<void> }
}) {
  const [chosen, setChosen] = useState<MediaItem[]>([])
  const [searchState, setSearchState] = useState({ accountId, input: '', query: '', page: 1 })
  const [picking, setPicking] = useState<{ accountId: string; id: string } | null>(null)
  const [loadState, setLoadState] = useState<MediaLoadState>({ accountId, status: 'loading' })
  const [selectError, setSelectError] = useState('')
  const [confirming, setConfirming] = useState(false)
  const [retry, setRetry] = useState(0)
  const request = useRef(0)
  const accountRef = useRef(accountId)
  accountRef.current = accountId
  const applySeq = useRef(0)
  const confirmingRef = useRef(false)
  const aliveRef = useRef(true)

  const activeSearch = searchState.accountId === accountId
    ? searchState
    : { accountId, input: '', query: '', page: 1 }
  const { input, query, page } = activeSearch
  const pickingId = picking?.accountId === accountId ? picking.id : null

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
      applySeq.current += 1
      confirmingRef.current = false
    }
  }, [])

  useEffect(() => {
    applySeq.current += 1
    confirmingRef.current = false
    setConfirming(false)
    setPicking(null)
    setChosen([])
    setSelectError('')
  }, [accountId])

  useEffect(() => {
    const current = ++request.current
    setLoadState({ accountId, status: 'loading' })
    setSelectError('')
    api.media.list(accountId, {
      kind: 'image', query: query || undefined, sort: 'newest',
      limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE,
    }).then((response) => {
      if (request.current !== current) return
      if (!response.success) throw new ApiError(500, response.error)
      if (!Array.isArray(response.data?.items)) throw new ApiError(500, 'invalid_media_response')
      setLoadState({
        accountId,
        status: 'ready',
        items: response.data.items.filter((item) => item.kind === 'image' && (item.lineAccountId === accountId || item.lineAccountId == null)),
        total: response.data.total,
      })
    }).catch((cause) => {
      if (request.current !== current) return
      setLoadState({ accountId, status: 'error', error: errorMessage(cause, '登録メディアを読み込めませんでした。') })
    })
    return () => { request.current += 1 }
  }, [accountId, query, page, retry])

  const scopedLoad: MediaLoadState = loadState.accountId === accountId ? loadState : { accountId, status: 'loading' }
  const effectiveLoading = scopedLoad.status === 'loading'
  const loadError = scopedLoad.status === 'error' ? scopedLoad.error : ''
  const visibleItems = scopedLoad.status === 'ready' ? scopedLoad.items : []
  const visibleTotal = scopedLoad.status === 'ready' ? scopedLoad.total : null
  const error = loadError || selectError

  const search = () => {
    setSearchState({ accountId, input, query: input.trim(), page: 1 })
  }
  const changePage = (next: number) => {
    setSearchState((current) => ({
      ...(current.accountId === accountId ? current : { accountId, input: '', query: '', page: 1 }),
      page: next,
    }))
  }
  const toggle = (item: MediaItem) => {
    setChosen((current) => current.some((one) => one.id === item.id) ? current.filter((one) => one.id !== item.id)
      : many && current.length < many.max ? [...current, item] : current)
  }
  const full = Boolean(many) && chosen.length >= (many?.max ?? 0)
  const run = async (item: MediaItem | null, action: () => Promise<void>) => {
    if (confirmingRef.current || confirming || effectiveLoading) return
    const requestAccount = accountId
    const seq = ++applySeq.current
    confirmingRef.current = true
    setConfirming(true)
    if (item) setPicking({ accountId, id: item.id })
    setSelectError('')
    try {
      await action()
    } catch (cause) {
      if (aliveRef.current && applySeq.current === seq && accountRef.current === requestAccount) {
        setSelectError(errorMessage(cause, '画像を読み込めませんでした。もう一度お試しください。'))
      }
    } finally {
      if (aliveRef.current && applySeq.current === seq && accountRef.current === requestAccount) {
        confirmingRef.current = false
        setConfirming(false)
        setPicking(null)
      }
    }
  }

  const title = target === 'google' ? 'Google用画像を登録メディアから選ぶ' : 'Instagram用画像を登録メディアから選ぶ'
  const first = (page - 1) * PAGE_SIZE + 1
  const last = Math.min(page * PAGE_SIZE, visibleTotal ?? 0)

  return <Dialog
    open title={title} headerIcon={false} dirty={false}
    designNode="post-media-picker" designWidth={850} exactDesignWidth
    designHeaderPadding="28px 24px 22px"
    designContentPadding="22px 24px 24px"
    busy={confirming} busyLabel="画像を読み込み中…"
    onCancel={onClose}
    footer={<DialogActions leadingAction={many ? `${chosen.length} / ${many.max}枚を選択中` : '画像を押すと、切り取りの窓へ進みます。'}>
      <Button onClick={onClose} disabled={confirming}>キャンセル</Button>
      {many ? <Button variant="primary" onClick={() => void run(null, () => many.onAdd(chosen))} disabled={!chosen.length || confirming} busy={confirming}>{chosen.length ? `${chosen.length}枚を追加する` : '追加する'}</Button> : null}
    </DialogActions>}
  >
    <div className={styles.body}>
      <form className={styles.search} onSubmit={(event) => { event.preventDefault(); search() }}>
        <TextField aria-label="画像名で検索" placeholder="画像名で検索" value={input} onChange={(event) => setSearchState((current) => ({
          ...(current.accountId === accountId ? current : { accountId, input: '', query: '', page: 1 }),
          input: event.target.value,
        }))} />
        <Button type="submit" disabled={confirming}>検索</Button>
      </form>
      <div className={styles.listHeading}>
        <span>{visibleTotal === null ? '登録済みの画像 —件' : `登録済みの画像 ${visibleTotal}件`}</span>
        <span>表示順：新しい順</span>
      </div>
      {effectiveLoading ? <ListState kind="loading" title="登録メディアを読み込んでいます" /> : null}
      {!effectiveLoading && error ? <Notice tone="danger" action={!confirming && visibleTotal === null ? <Button onClick={() => setRetry((value) => value + 1)}>読み直す</Button> : undefined}>{error}</Notice> : null}
      {!effectiveLoading && !error && visibleItems.length === 0 ? <ListState kind="empty" title={query ? `「${query}」に合う画像がありません` : '選べる画像がありません'} description={query ? '別の名前で検索してください。' : '先に登録メディアへ画像を追加してください。'} /> : null}
      {!effectiveLoading && visibleItems.length > 0 ? <>
        <MediaPickTiles label="登録メディアの画像">
          {visibleItems.map((item) => {
            const order = chosen.findIndex((one) => one.id === item.id)
            return <li key={item.id}>
            <MediaPickTile
              src={api.media.contentUrl(item.id, accountId)} name={item.filename} note={registeredAt(item.createdAt)}
              aria-label={order >= 0 ? `${item.filename} を選ぶのをやめる（${order + 1}番目）` : `${item.filename} を選ぶ`} picking={pickingId === item.id}
              badge={order >= 0 ? order + 1 : undefined} pressed={many ? order >= 0 : undefined}
              onClick={() => many ? toggle(item) : void run(item, () => onSelect(item))} disabled={confirming || (full && order < 0)}
            />
          </li>
          })}
        </MediaPickTiles>
        <div className={styles.pagination}>
          <span>{first}–{last} / {visibleTotal}件</span>
          <Pagination page={page} pageCount={Math.ceil((visibleTotal ?? 0) / PAGE_SIZE)} onPageChange={changePage} ariaLabel="登録メディアのページ送り" disabled={confirming} mode="cursor" />
        </div>
      </> : null}
    </div>
  </Dialog>
}
