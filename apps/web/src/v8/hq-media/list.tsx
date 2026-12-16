'use client'

/*
 * 統括の登録メディア一覧（Pen 1216-t01-hq-media v05：① EPGoF・② p03tKf・③ o4yCPc）。
 * 中身は店の登録メディア一覧と同じ部品（数の帯・フォルダの列・検索・よく使う絞り込み・札・下の帯）。
 * 統括ではどの札も選べる。選んだものは［アカウントへ配る］で、店の同じ名前のフォルダへ配る。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Archive, Bookmark as FilterBookmark, Check as FilterCheck, EyeOff, HardDrive, Images, LayoutGrid, List as ListIcon, Plus, Send } from 'lucide-react'
import { FOLDER_SELECT_COLORS, type MediaItem } from '@line-crm/shared'
import ActionMenu from '@/components/shared/action-menu'
import BulkBar from '@/components/shared/bulk-bar'
import Button from '@/components/shared/button'
import Checkbox from '@/components/shared/checkbox'
import ConfirmDialog from '@/components/shared/confirm-dialog'
import Dialog, { DialogActions } from '@/components/shared/dialog'
import EmptyList from '@/components/shared/empty-list'
import FolderEditorDialog from '@/components/shared/folder-editor-dialog'
import FolderPanel, { FolderPanelNote, type FolderPanelRow } from '@/components/shared/folder-panel'
import FolderSelect, { folderById } from '@/components/shared/folder-select'
import { deleteFolderDescription } from '@/components/shared/folder-row-actions'
import KpiBand from '@/components/shared/kpi-band'
import KpiCard from '@/components/shared/kpi-card'
import ListState from '@/components/shared/list-state'
import ListToolbar from '@/components/shared/list-toolbar'
import { useListUrlValue } from '@/components/shared/list-url-state'
import Notice from '@/components/shared/notice'
import Pagination from '@/components/shared/pagination'
import PermissionGatedButton from '@/components/shared/permission-gated-button'
import SegmentedControl from '@/components/shared/segmented'
import Select from '@/components/shared/select'
import { notifyToast } from '@/components/shared/toast'
import { ListPage } from '@/components/templates'
import { ListPageCards, ListPager } from '@/components/templates/list-page'
import ListRange from '@/components/ui/list-range'
import { api } from '@/lib/api'
import { formatNumber } from '@/lib/format'
import { japaneseDetailOf } from '@/components/shared/api-error-message'
import { SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import { usePageTitle } from '@/components/shell/page-chrome'
import { hqMediaAsMediaItem } from '@/components/shared/hq-media-picker-dialog'
import { hqMediaApi, readFileAsDataUrl, type HqMediaFolder, type HqMediaItem, type HqMediaKind, type HqMediaSummary } from '@/lib/hq-media-api'
import { canManageRole, useStaffRole } from '@/lib/staff-role'
import { MEDIA_KINDS, MediaCardV8, MediaPreviewOverlay, formatMediaSize } from '@/v8/contents/public/media-card/index'
import { AccountDistributionWindow } from '@/v8/hq-banners/public/distribution/index'
import { useDistributionFolders } from '@/v8/hq-templates/public/distribution-accounts/index'

type View = 'grid' | 'list'
const PAGE_SIZES = [{ value: '20', label: '20件表示' }, { value: '50', label: '50件表示' }, { value: '100', label: '100件表示' }]
const ALL = 'all'
const UNFILED = 'none'
const WORDING = { subject: 'もの', unit: '件', destination: '店の登録メディアの同じ名前のフォルダ' }

/** サーバの日本語の理由があればそれを、無ければ画面の言葉を出す。 */
function failureText(caught: unknown, fallback: string): string {
  return japaneseDetailOf(caught) || fallback
}

export default function HqMediaListV8() {
  usePageTitle('登録メディア一覧')
  const saveErrors = useSaveFormErrors()
  const role = useStaffRole()
  const canManage = canManageRole(role)
  const [view, setView] = useListUrlValue<View>('view', 'grid')
  const [folderFilter, setFolderFilter] = useListUrlValue<string>('folder', ALL)
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState<HqMediaKind | null>(null)
  const [archivedOnly, setArchivedOnly] = useState(false)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const [items, setItems] = useState<HqMediaItem[] | null>(null)
  const [total, setTotal] = useState(0)
  const [summary, setSummary] = useState<HqMediaSummary | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [error, setError] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [selectedItems, setSelectedItems] = useState<Map<string, HqMediaItem>>(new Map())
  const [openMenuId, setOpenMenuId] = useState<string | null>(null)
  const [preview, setPreview] = useState<HqMediaItem | null>(null)
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null)
  const [renameBusy, setRenameBusy] = useState(false)
  const [renameError, setRenameError] = useState('')
  const [moveTarget, setMoveTarget] = useState<HqMediaItem | null>(null)
  const [moveFolderId, setMoveFolderId] = useState('')
  const [archiveTarget, setArchiveTarget] = useState<HqMediaItem | null>(null)
  const [deleteTargets, setDeleteTargets] = useState<HqMediaItem[] | null>(null)
  const [dialogBusy, setDialogBusy] = useState(false)
  const [dialogError, setDialogError] = useState('')
  const [folderDialog, setFolderDialog] = useState<{ editing: HqMediaFolder | null } | null>(null)
  const [folderName, setFolderName] = useState('')
  const [folderColor, setFolderColor] = useState<string | null>(FOLDER_SELECT_COLORS[0].value)
  const [folderNameError, setFolderNameError] = useState('')
  const [deletingFolder, setDeletingFolder] = useState<HqMediaFolder | null>(null)
  const [uploading, setUploading] = useState(false)
  const [filterMenuOpen, setFilterMenuOpen] = useState(false)
  const filterAnchor = useRef<HTMLElement | null>(null)
  const fileInput = useRef<HTMLInputElement | null>(null)
  const [accounts, setAccounts] = useState<Array<{ id: string; name: string }>>([])
  const [accountsFailed, setAccountsFailed] = useState(false)
  const [distributionOpen, setDistributionOpen] = useState(false)
  const [distributionFilter, setDistributionFilter] = useState('all')
  const distributionFolders = useDistributionFolders(distributionOpen)
  const loadSeq = useRef(0)

  const folders = summary?.folders ?? []
  const folderFilterValid = folderFilter === ALL || folderFilter === UNFILED || folders.some((folder) => folder.id === folderFilter) || summary === null
  const activeFolder = folderFilterValid ? folderFilter : ALL

  const load = useCallback(async () => {
    const seq = ++loadSeq.current
    try {
      const res = await hqMediaApi.list({ folder: activeFolder, kind: kind ?? undefined, q: query, archived: archivedOnly, limit: pageSize, offset: (page - 1) * pageSize })
      if (seq !== loadSeq.current) return
      setItems(res.data.items)
      setTotal(res.data.total)
      setLoadFailed(false)
    } catch {
      if (seq !== loadSeq.current) return
      setLoadFailed(true)
    }
  }, [activeFolder, kind, query, archivedOnly, page, pageSize])

  const loadSummary = useCallback(async () => {
    try {
      setSummary((await hqMediaApi.summary()).data)
    } catch {
      setSummary(null)
    }
  }, [])

  const reload = useCallback(() => Promise.all([load(), loadSummary()]).then(() => undefined), [load, loadSummary])

  useEffect(() => { void load() }, [load])
  useEffect(() => { void loadSummary() }, [loadSummary])
  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const res = await api.lineAccounts.list()
        if (!res.success) throw new Error(res.error)
        if (cancelled) return
        setAccounts(res.data.filter((account) => !account.archivedAt).map((account) => ({ id: account.id, name: account.displayName ?? account.name })))
        setAccountsFailed(false)
      } catch {
        if (!cancelled) setAccountsFailed(true)
      }
    })()
    return () => { cancelled = true }
  }, [])

  const current = items ?? []
  const pageCount = Math.max(1, Math.ceil(total / pageSize))
  const folderOf = (id: string | null) => {
    const folder = id ? folders.find((f) => f.id === id) : null
    return folder ? { name: folder.name, color: folder.color } : null
  }
  const toggle = (item: HqMediaItem) => {
    setSelected((prev) => { const next = new Set(prev); if (next.has(item.id)) next.delete(item.id); else next.add(item.id); return next })
    setSelectedItems((prev) => { const next = new Map(prev); if (next.has(item.id)) next.delete(item.id); else next.set(item.id, item); return next })
  }
  const clearSelection = () => { setSelected(new Set()); setSelectedItems(new Map()) }
  const selectable = current.filter((item) => !item.archivedAt)
  const allSelected = selectable.length > 0 && selectable.every((item) => selected.has(item.id))

  const selectFolder = (id: string) => { setFolderFilter(id); setPage(1) }
  const hasFilter = activeFolder !== ALL || Boolean(query.trim()) || kind !== null || archivedOnly
  const clearFilters = () => { setFolderFilter(ALL); setQuery(''); setKind(null); setArchivedOnly(false); setPage(1) }

  const uploadFiles = async (files: FileList | null) => {
    if (!files?.length || uploading) return
    setUploading(true); setError('')
    const folderId = activeFolder !== ALL && activeFolder !== UNFILED ? activeFolder : null
    let done = 0
    /* 形式と大きさは送る前に確かめ、合わないものは名前を添えて知らせる。 */
    const unfit = (file: File) => !['image/png', 'image/jpeg'].includes(file.type) ? `${file.name}：画像は PNG・JPEG を選んでください`
      : file.size > 10 * 1024 * 1024 ? `${file.name}：10MB までの画像を選んでください` : ''
    try {
      for (const file of Array.from(files)) {
        const reason = unfit(file)
        if (reason) { setError(done > 0 ? `${formatNumber(done)}件を登録しました。${reason}` : reason); return }
        await hqMediaApi.upload({ filename: file.name, data: await readFileAsDataUrl(file), folderId })
        done += 1
      }
      notifyToast(`${formatNumber(done)}件を登録しました`)
    } catch (caught) {
      setError(done > 0 ? `${formatNumber(done)}件を登録しました。${failureText(caught, '登録できませんでした')}` : failureText(caught, '登録できませんでした。もう一度お試しください。'))
    } finally {
      setUploading(false)
      if (fileInput.current) fileInput.current.value = ''
      await reload()
    }
  }

  /* 店の登録メディアと同じく、ファイルとして保存する（別タブで開かない）。 */
  const downloadItem = async (item: HqMediaItem) => {
    try {
      const response = await fetch(item.url)
      if (!response.ok) throw new Error('download')
      const href = URL.createObjectURL(await response.blob())
      const link = document.createElement('a')
      link.href = href
      link.download = item.filename
      link.click()
      URL.revokeObjectURL(href)
    } catch {
      setError('ダウンロードできませんでした。時間をおいて、もう一度お試しください。')
    }
  }

  const rename = async () => {
    if (!renaming || renameBusy) return
    setRenameBusy(true); setRenameError('')
    try {
      await hqMediaApi.update(renaming.id, { filename: renaming.value })
      setRenaming(null)
      await load()
    } catch (caught) {
      if (!saveErrors.capture(caught)) setRenameError(failureText(caught, '名前を変えられませんでした'))
    } finally { setRenameBusy(false) }
  }

  const runDialog = async (action: () => Promise<unknown>, done: () => void, message: string) => {
    if (dialogBusy) return
    setDialogBusy(true); setDialogError('')
    try {
      await action()
      done()
      notifyToast(message)
      await reload()
    } catch (caught) {
      setDialogError(failureText(caught, 'できませんでした。もう一度お試しください。'))
    } finally { setDialogBusy(false) }
  }

  const saveFolder = async () => {
    const name = folderName.trim()
    if (!name || dialogBusy || !folderDialog) return
    setDialogBusy(true); setDialogError(''); setFolderNameError('')
    try {
      if (folderDialog.editing) await hqMediaApi.updateFolder(folderDialog.editing.id, name, folderColor)
      else {
        const created = await hqMediaApi.createFolder(name, folderColor)
        setFolderFilter(created.data.id)
      }
      setFolderDialog(null)
      await reload()
    } catch (caught) {
      if (!saveErrors.capture(caught)) {
        const message = failureText(caught, 'フォルダを保存できませんでした')
        if (message.includes('名前')) setFolderNameError(message)
        else setDialogError(message)
      }
    } finally { setDialogBusy(false) }
  }

  const kindLabel = (value: HqMediaKind) => MEDIA_KINDS.find((k) => k.key === value)?.label ?? 'ファイル'
  const kindBreakdown = summary ? `画像${formatNumber(summary.kindTotals.image)}・音声${formatNumber(summary.kindTotals.audio)}・動画${formatNumber(summary.kindTotals.video)}・PDF${formatNumber(summary.kindTotals.file)}` : '—（未取得）'
  const usage = summary ? formatMediaSize(summary.sizeBytes).split(' ') : null
  const kpiCards = [
    { key: 'total', title: '登録メディア', icon: Images, value: summary?.total ?? null, unit: '件', detail: kindBreakdown },
    { key: 'undelivered', title: 'どこでも使っていない', icon: EyeOff, value: summary?.undeliveredTotal ?? null, unit: '件', detail: '消してよいか確かめられます' },
    { key: 'usage', title: '使っている容量', icon: HardDrive, value: null, valueText: usage?.[0], valueTextWithUnit: true, unit: usage?.[1] ?? '', detail: summary ? '統括の登録メディアの合計' : '—（未取得）' },
    { key: 'archived', title: 'アーカイブ', icon: Archive, value: summary?.archivedTotal ?? null, unit: '件', detail: '一覧と新規選択から外したもの' },
  ]

  const filterChoices = [
    ...MEDIA_KINDS.map((k) => ({ id: k.key, label: `${k.label}だけ`, active: kind === k.key && !archivedOnly,
      run: () => { setKind(kind === k.key ? null : k.key); setArchivedOnly(false); setPage(1) } })),
    { id: 'archived', label: 'アーカイブ済みだけ', active: archivedOnly, run: () => { setArchivedOnly(!archivedOnly); setKind(null); setPage(1) } },
  ]
  const activeFilterLabels = filterChoices.filter((item) => item.active).map((item) => item.label)
  const savedBox = <>
    <Button variant="secondary" type="button" filterActive={activeFilterLabels.length > 0}
      aria-label={activeFilterLabels.length ? `よく使う絞り込み：${activeFilterLabels.join('・')}` : 'よく使う絞り込み'}
      aria-haspopup="menu" aria-expanded={filterMenuOpen}
      onClick={(event) => { filterAnchor.current = event.currentTarget; setFilterMenuOpen((open) => !open) }}>
      <FilterBookmark size={16} aria-hidden="true" />
      {activeFilterLabels.length === 0 ? 'よく使う絞り込み' : activeFilterLabels[0]}
    </Button>
    <ActionMenu open={filterMenuOpen} onClose={() => setFilterMenuOpen(false)} anchorRef={filterAnchor} matchAnchorWidth ariaLabel="よく使う絞り込み" choiceHeading="種類" items={[
      ...filterChoices.map((item) => ({ id: item.id, label: item.label,
        icon: item.active ? <FilterCheck size={16} aria-hidden="true" /> : <span aria-hidden="true" />,
        onSelect: () => { setFilterMenuOpen(false); item.run() } })),
      ...(activeFilterLabels.length ? [{ id: 'clear-filters', label: 'すべて外す', dividerBefore: true, onSelect: () => { setFilterMenuOpen(false); setKind(null); setArchivedOnly(false); setPage(1) } }] : []),
    ]} />
  </>

  const uploadButton = (
    <PermissionGatedButton allowed={canManage} type="button" variant="primary" className="v8-folder-create w-full" busy={uploading} busyLabel="登録しています…" onClick={() => fileInput.current?.click()}>
      <Plus size={16} aria-hidden="true" />メディアを登録する
    </PermissionGatedButton>
  )
  const folderRows: FolderPanelRow[] = [
    { kind: 'all', id: ALL, label: 'すべて', count: summary ? summary.total : null },
    ...folders.map((folder) => ({
      kind: 'folder' as const, id: folder.id, label: folder.name, color: folder.color, count: folder.count,
      ...(canManage ? {
        onEdit: () => { setDialogError(''); setFolderNameError(''); setFolderName(folder.name); setFolderColor(folder.color); setFolderDialog({ editing: folder }) },
        onDelete: () => { setDialogError(''); setDeletingFolder(folder) },
      } : {}),
    })),
    { kind: 'unfiled', id: UNFILED, label: '未分類', count: summary ? summary.ungroupedCount : null },
  ]

  const distributionItems = useMemo(() => [...selectedItems.values()].filter((item) => !item.archivedAt), [selectedItems])
  const deliver = async (item: HqMediaItem, ids: string[]) => {
    const res = await hqMediaApi.deliver(item.id, ids)
    setSelectedItems((prev) => { const next = new Map(prev); if (next.has(item.id)) next.set(item.id, res.data.item); return next })
  }
  const closeDistribution = (deliveredIds: string[]) => {
    setDistributionOpen(false)
    setSelected((prev) => new Set([...prev].filter((id) => !deliveredIds.includes(id))))
    setSelectedItems((prev) => new Map([...prev].filter(([id]) => !deliveredIds.includes(id))))
    void reload()
  }

  return (
    <SaveErrorScope errors={saveErrors}><ListPage createPlacement="narrow-heading" heightMode="content" skeleton contentInset toolbarRowGap="card" headingSize="regular"
      title="登録メディア一覧"
      help="統括で使う画像の置き場です。選んだものをアカウントへ配ると、店の登録メディアの同じ名前のフォルダに入ります。"
      stats={(
        <KpiBand aria-label="登録メディアの集計">
          {kpiCards.map((card) => (
            <KpiCard key={card.key} presentation="band" title={card.title} icon={<card.icon size={16} aria-hidden="true" />}
              value={card.value} valueText={card.valueText} valueTextWithUnit={card.valueTextWithUnit}
              unit={card.value == null && card.valueText == null ? '' : card.unit} detail={card.detail} />
          ))}
        </KpiBand>
      )}
      folders={(
        <FolderPanel rows={folderRows} activeId={activeFolder} onSelect={selectFolder} createAction={uploadButton}
          onAddFolder={canManage ? () => { setDialogError(''); setFolderNameError(''); setFolderName(''); setFolderColor(FOLDER_SELECT_COLORS[0].value); setFolderDialog({ editing: null }) } : undefined}
          addFolderLabel="フォルダを追加">
          <FolderPanelNote>フォルダを消しても、中のメディアは未分類に残ります</FolderPanelNote>
        </FolderPanel>
      )}
      folderNav={{ rows: folderRows.map((row) => ({ id: row.id, label: row.label })), activeId: activeFolder, onSelect: selectFolder, createAction: uploadButton }}
      toolbar={(
        <>
          {error ? <Notice tone="danger" message={error} onClose={() => setError('')} /> : null}
          <ListToolbar singleRow
            search={{ placeholder: 'ファイル名で探す', label: 'ファイル名で探す', width: 240, value: query, onChange: (value) => { setQuery(value); setPage(1) } }}
            trailing={(
              <>
                {savedBox}
                <SegmentedControl<View> aria-label="並べ方" size="small" value={view} onChange={setView}
                  options={[
                    { value: 'grid', label: <LayoutGrid aria-hidden="true" size={16} />, ariaLabel: '格子で並べる' },
                    { value: 'list', label: <ListIcon aria-hidden="true" size={16} />, ariaLabel: '一覧で並べる' },
                  ]} />
                <Select aria-label="表示件数" value={String(pageSize)} options={PAGE_SIZES} size="page-size" onChange={(value) => { setPageSize(Number(value)); setPage(1) }} />
              </>
            )}
          />
        </>
      )}
      pagination={(
        <div>
          {items && !loadFailed && total > 0 ? (
            <ListPager>
              <ListRange total={total} first={(page - 1) * pageSize + 1} last={Math.min(page * pageSize, total)} />
              {canManage ? (
                <Checkbox checked={allSelected} onCheckedChange={() => {
                  if (allSelected) { for (const item of selectable) if (selected.has(item.id)) toggle(item) }
                  else for (const item of selectable) if (!selected.has(item.id)) toggle(item)
                }}>すべてのメディアを選択</Checkbox>
              ) : null}
              <Pagination page={page} pageCount={pageCount} onPageChange={setPage} />
            </ListPager>
          ) : null}
          {canManage ? (
            <BulkBar filtered={hasFilter} onClear={clearSelection} count={selected.size} hint="対象を確認してから操作を選んでください">
              <Button type="button" variant="primary" disabled={distributionItems.length === 0} disabledReason={distributionItems.length === 0 ? 'アーカイブ済みは配れません' : undefined}
                onClick={() => setDistributionOpen(true)}>
                <Send size={16} aria-hidden="true" />アカウントへ配る
              </Button>
              <Button type="button" variant="text" textTone="danger" onClick={() => { setDialogError(''); setDeleteTargets([...selectedItems.values()]) }}>
                選択したメディアを削除
                {selected.size > 0 && <span>（{selected.size}）</span>}
              </Button>
            </BulkBar>
          ) : null}
        </div>
      )}
      overlays={(
        <>
          <input ref={fileInput} type="file" accept="image/png,image/jpeg" multiple hidden onChange={(event) => void uploadFiles(event.target.files)} />
          {preview ? <MediaPreviewOverlay filename={preview.filename} kind={preview.kind} src={preview.url} onClose={() => setPreview(null)} /> : null}
          <FolderEditorDialog
            name={folderName} onNameChange={(next) => { setFolderName(next); setFolderNameError('') }} color={folderColor} onColorChange={setFolderColor}
            nameError={folderNameError || undefined}
            open={folderDialog !== null}
            title={folderDialog?.editing ? 'フォルダを直す' : 'フォルダを追加'}
            description="メディアを分けてしまう箱です。消しても、中のメディアは未分類に残ります。"
            busy={dialogBusy} error={dialogError || undefined}
            confirmLabel={folderDialog?.editing ? '保存する' : 'フォルダを追加'} cancelLabel="キャンセル"
            onCancel={() => { if (!dialogBusy) setFolderDialog(null) }}
            onConfirm={() => saveFolder()}
          />
          <ConfirmDialog
            open={deletingFolder !== null}
            title={`フォルダ「${deletingFolder?.name ?? ''}」を消しますか？`}
            description={deleteFolderDescription('メディア', deletingFolder?.count ?? null)}
            confirmLabel="フォルダを消す" cancelLabel="キャンセル" destructive
            busy={dialogBusy} error={dialogError || undefined}
            onCancel={() => { if (!dialogBusy) setDeletingFolder(null) }}
            onConfirm={() => runDialog(() => hqMediaApi.deleteFolder(deletingFolder!.id), () => { if (activeFolder === deletingFolder?.id) setFolderFilter(ALL); setDeletingFolder(null) }, 'フォルダを消しました')}
          />
          <Dialog open={moveTarget !== null} title={moveTarget ? `「${moveTarget.filename}」をフォルダへ移しますか？` : ''}
            description="中のメディアはそのまま残り、しまう場所だけが変わります。" busy={dialogBusy} error={dialogError || undefined}
            onCancel={() => { if (!dialogBusy) setMoveTarget(null) }}
            footer={<DialogActions>
              <Button type="button" onClick={() => setMoveTarget(null)} disabled={dialogBusy}>キャンセル</Button>
              <Button type="button" variant="primary" busy={dialogBusy} busyLabel="処理中…"
                onClick={() => runDialog(() => hqMediaApi.update(moveTarget!.id, { folderId: moveFolderId || null }), () => setMoveTarget(null), 'フォルダへ移しました')}>移す</Button>
            </DialogActions>}>
            <FolderSelect aria-label="移し先のフォルダ" label="移し先" value={moveFolderId} onChange={setMoveFolderId} folders={folders.map((folder) => folderById({ id: folder.id, name: folder.name, color: folder.color }))} />
          </Dialog>
          <ConfirmDialog
            open={archiveTarget !== null}
            title={archiveTarget?.archivedAt ? `「${archiveTarget.filename}」を一覧へ戻しますか？` : `「${archiveTarget?.filename ?? ''}」をアーカイブしますか？`}
            description={archiveTarget?.archivedAt ? '一覧と新規選択へ戻ります。' : '一覧と新規選択から外れます。配った先のメディアはそのまま残ります。'}
            confirmLabel={archiveTarget?.archivedAt ? '一覧へ戻す' : 'アーカイブする'} cancelLabel="キャンセル"
            busy={dialogBusy} error={dialogError || undefined}
            onCancel={() => { if (!dialogBusy) setArchiveTarget(null) }}
            onConfirm={() => runDialog(() => archiveTarget!.archivedAt ? hqMediaApi.restore(archiveTarget!.id) : hqMediaApi.archive(archiveTarget!.id), () => setArchiveTarget(null), archiveTarget?.archivedAt ? '一覧へ戻しました' : 'アーカイブしました')}
          />
          <ConfirmDialog
            open={deleteTargets !== null}
            title={deleteTargets?.length === 1 ? `「${deleteTargets[0].filename}」を削除しますか？` : `${formatNumber(deleteTargets?.length ?? 0)} 件のメディアを削除しますか？`}
            description="消せるのは、ここで登録してまだどのアカウントにも配っていないものだけです。元に戻せません。"
            confirmLabel="削除する" cancelLabel="キャンセル" destructive
            busy={dialogBusy} error={dialogError || undefined}
            onCancel={() => { if (!dialogBusy) setDeleteTargets(null) }}
            onConfirm={() => runDialog(async () => { for (const item of deleteTargets ?? []) await hqMediaApi.remove(item.id) }, () => { setDeleteTargets(null); clearSelection() }, '削除しました')}
          />
          {distributionOpen && canManage ? (
            <AccountDistributionWindow projectName="登録メディア" images={distributionItems} accounts={accounts} accountsFailed={accountsFailed}
              folders={distributionFolders} filter={distributionFilter} onFilter={setDistributionFilter} wording={WORDING}
              deliverImage={deliver} failureMessage={(caught) => failureText(caught, '配れませんでした')} onClose={closeDistribution} />
          ) : null}
        </>
      )}
    >
      {loadFailed ? (
        <ListState kind="error" title="表示できませんでした" description="再読み込みしても直らないときは、エラー報告へお知らせください。" onRetry={() => void load()} />
      ) : items === null ? (
        <ListState kind="loading" title="読み込んでいます" description="このまま少しお待ちください。" />
      ) : current.length === 0 ? (
        <EmptyList icon={<Images aria-hidden="true" />} title="まだメディアがありません" description="アカウントへ配る画像を置いておきます。"
          create={{ label: '最初のメディアを登録する', onClick: () => fileInput.current?.click() }} canCreate={canManage}
          filtered={hasFilter} onClearFilters={clearFilters} filteredDescription="種類、フォルダ、検索を外すと、すべて出ます" />
      ) : (
        <ListPageCards key={view} columns={view === 'grid' ? 4 : 1}>
          {current.map((item) => (
            <MediaCardV8 key={item.id} item={hqMediaAsMediaItem(item)} view={view} displaySrc={item.url} kindLabel={kindLabel(item.kind)}
              folder={folderOf(item.folderId)} canManageMedia={canManage} managementPermissionReason="統括の管理者だけが変えられます"
              selected={selected.has(item.id)} downloading={false} menuOpen={openMenuId === item.id}
              renaming={renaming?.id === item.id ? renaming : null} renamingBusy={renameBusy} renameConflict={false} renameError={renameError}
              selectRule={{ disabled: Boolean(item.archivedAt), title: item.archivedAt ? 'アーカイブ済みは選べません。一覧へ戻してから選んでください' : undefined }}
              onToggleSelect={() => toggle(item)}
              onPreview={() => setPreview(item)}
              onToggleMenu={() => setOpenMenuId((id) => (id === item.id ? null : item.id))}
              onCloseMenu={() => setOpenMenuId(null)}
              onDownload={() => { void downloadItem(item) }}
              onRenameStart={() => { setRenameError(''); setRenaming({ id: item.id, value: item.filename }) }}
              onRenameCancel={() => setRenaming(null)}
              onRenameChange={(value) => setRenaming((cur) => (cur?.id === item.id ? { ...cur, value } : cur))}
              onRenameConfirm={() => { void rename() }}
              onRenameReload={() => { void load() }}
              onMoveStart={() => { setDialogError(''); setMoveFolderId(item.folderId ?? ''); setMoveTarget(item) }}
              onArchiveStart={() => { setDialogError(''); setArchiveTarget(item) }}
              onDeleteStart={() => { setDialogError(''); setDeleteTargets([item]) }}
            />
          ))}
        </ListPageCards>
      )}
    </ListPage></SaveErrorScope>
  )
}
