'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { api, ApiError } from '@/lib/api'
import type { RichMenuGroupListItem } from '@/lib/api/types/rich-menus'
import { EntityPickerDialog, type EntityPickerItem } from '@/components/shared/entity-picker'
import { useEntityFolders } from '@/components/shared/entity-picker-sources'
import Dialog from '@/components/shared/dialog'
import TextLink from '@/components/shared/text-link'
import Button from '@/components/shared/button'
import MediaThumbnail from '@/components/shared/media-thumbnail'
import styles from './friend-rich-menu-picker.module.css'
import { notifyToast } from '@/components/shared/toast'
import { isInternalRichMenuName, richMenuDisplayName } from '@/lib/rich-menu-display-name'

export type FriendRichMenuState = { id: string | null; name: string | null; isDefault: boolean }

/** 窓のいちばん上の行（この友だちだけの指定を外す）。 */
export const EVERYONE_CHOICE = '__everyone__'

/** 今どれが出ているかの1行。API は「手で指定」と「条件で自動」を区別して返さないので、個別のときはまとめて言う。 */
export function currentRichMenuLine(current: FriendRichMenuState | null): string {
  if (!current?.id) return '今は、リッチメニューが出ていません。'
  if (current.isDefault) {
    const readable = isInternalRichMenuName(current.name) ? null : current.name!.trim()
    return readable ? `今は、みんなと同じメニュー（${readable}）が出ています。` : '今は、みんなと同じメニューが出ています。'
  }
  return `今は、この友だちに個別のメニュー（${richMenuDisplayName(current)}）が出ています。`
}

/** 失敗の知らせ。前の表示はそのまま（成功するまで欄の名前は変えない）。 */
function changeErrorText(caught: unknown): string {
  if (caught instanceof ApiError && caught.status === 404) return 'このリッチメニューが見つかりません。消された可能性があります。一覧を読み直して選び直してください。'
  if (caught instanceof ApiError && caught.status === 403) return 'この操作をする権限がありません。オーナーか管理者に頼んでください。'
  return 'LINE がメニューの変更を受け付けませんでした。友だちがブロックしているか、メニューが消された可能性があります。表示は前のままです。'
}

/**
 * 友だち1人ぶんのリッチメニューを選ぶ窓（共通の選ぶ窓：左にフォルダ・検索・候補・見本）。
 * 1つ選ぶ → 確かめ（この友だちの LINE のメニューがすぐに変わります）→ 変更する。成功したら onChanged で欄の名前をすぐ変える。
 * 候補は公開中のリッチメニューだけ。画像が無い物は理由つきで押せない。
 */
export default function FriendRichMenuPicker({ friendId, accountId, current, onChanged, onClose }: {
  friendId: string
  accountId: string | null
  current: FriendRichMenuState | null
  onChanged: (next: FriendRichMenuState) => void
  onClose: () => void
}) {
  const [groups, setGroups] = useState<RichMenuGroupListItem[] | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [reload, setReload] = useState(0)
  const [picked, setPicked] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const busyRef = useRef(false)
  const folders = useEntityFolders('rich_menu', accountId)
  const loadFolders = folders.load
  useEffect(() => { loadFolders() }, [loadFolders])
  useEffect(() => {
    if (!accountId) { setLoadFailed(true); return }
    let alive = true
    setGroups(null); setLoadFailed(false)
    Promise.resolve().then(() => api.richMenuGroups.list(accountId)).then((res) => {
      if (!alive) return
      if (res.success) setGroups(res.data); else setLoadFailed(true)
    }, () => { if (alive) setLoadFailed(true) })
    return () => { alive = false }
  }, [accountId, reload])

  const published = useMemo(() => (groups ?? []).filter((group) => group.status === 'published'), [groups])
  const everyoneGroup = published.find((group) => group.isDefaultForAll) ?? null
  const hasTargeting = published.some((group) => group.targetingEnabled)
  const items = useMemo<EntityPickerItem[]>(() => [
    { id: EVERYONE_CHOICE, name: 'みんなと同じにする（この友だちだけの指定を外す）', folderId: null, frequent: true, meta: everyoneGroup ? `みんなに出しているもの：${everyoneGroup.name}` : undefined },
    ...published.map((group) => ({
      id: group.id,
      name: group.name,
      folderId: group.folderId,
      disabled: !group.thumbnailR2Key,
      meta: !group.thumbnailR2Key ? '画像が無いため選べません' : group.isDefaultForAll ? 'みんなに出しているもの' : group.targetingEnabled ? '条件で出し分けているもの' : undefined,
    })),
  ], [published, everyoneGroup])

  const pickedGroup = published.find((group) => group.id === picked) ?? null
  const pickedName = picked === EVERYONE_CHOICE ? 'みんなと同じメニュー' : pickedGroup?.name ?? ''

  const change = async () => {
    if (busyRef.current || !picked) return
    busyRef.current = true
    setBusy(true); setError('')
    try {
      if (picked === EVERYONE_CHOICE) {
        const res = await api.friends.unlinkRichMenu(friendId)
        if (!res.success) throw new Error('unlink')
        // 全員向けが無い店では、指定を外すとメニューは出ない（「設定なし」）。仮の番号を入れない。
        onChanged({ id: everyoneGroup?.id ?? null, name: everyoneGroup?.name ?? null, isDefault: true })
      } else {
        const detail = await api.richMenuGroups.get(picked)
        if (!detail.success) throw new Error('detail')
        const page = detail.data.pages.find((p) => p.id === detail.data.defaultPageId) ?? detail.data.pages[0]
        if (!page?.lineRichmenuId) { setError('このメニューはまだ LINE に出ていないため、付けられません。リッチメニューの一覧で公開を確かめてください。'); return }
        const res = await api.friends.linkRichMenu(friendId, page.lineRichmenuId)
        if (!res.success) throw new Error('link')
        onChanged({ id: page.lineRichmenuId, name: detail.data.name, isDefault: false })
      }
      notifyToast('リッチメニューを変更しました')
      onClose()
    } catch (caught) {
      setError(changeErrorText(caught))
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  const pickedThumb = pickedGroup?.thumbnailR2Key ?? null
  if (picked) {
    return <Dialog open title="リッチメニューを変更しますか？" designWidth={480} busy={busy} error={error || undefined} confirmLabel="変更する"
      onConfirm={() => void change()} onCancel={() => { if (!busy) { setPicked(null); setError('') } }}>
      <p className={styles.body}>この友だちの LINE のメニューがすぐに変わります。</p>
      <p className={styles.body}><strong>{pickedName}</strong></p>
      {pickedThumb ? <span className={styles.thumb}><MediaThumbnail kind="image" src={api.richMenuGroups.imageUrl(pickedThumb)} alt={`${pickedName}の見本`} failedLabel="リッチメニューの画像を表示できません" /></span> : null}
      {hasTargeting ? <p className={styles.body}>このアカウントには条件で自動に切り替える設定があるため、あとで自動で変わることがあります。</p> : null}
    </Dialog>
  }
  const state = loadFailed
    ? <p role="alert" className={styles.note}>リッチメニューを読み込めませんでした。<Button variant="text" size="inline" onClick={() => setReload((n) => n + 1)}>もう一度読み込む</Button></p>
    : groups === null ? <p className={styles.note}>リッチメニューを読み込んでいます…</p>
    : published.length === 0 ? <p className={styles.note}>公開中のリッチメニューはありません。</p> : undefined
  return <EntityPickerDialog
    title="リッチメニューを選ぶ"
    description={currentRichMenuLine(current)}
    items={state && groups === null ? [] : items}
    folders={folders.folders}
    foldersFailed={folders.failed}
    state={groups === null || loadFailed ? state : undefined}
    listFooter={<p className={styles.note}><TextLink inline href="/rich-menus">リッチメニューの一覧を開く</TextLink></p>}
    searchPlaceholder="リッチメニューの名前で探す"
    confirmLabel="次へ"
    onConfirm={(id) => { setError(''); setPicked(id) }}
    onCancel={onClose}
  />
}
