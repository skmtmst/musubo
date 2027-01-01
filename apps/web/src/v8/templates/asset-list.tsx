'use client'

import { favoriteFilterChoices } from '@/components/shared/favorite-filters-menu';
import { describeFolderFailure } from '@/components/shared/folder-failure'

import { Check as FilterCheck, Bookmark as FilterBookmark } from 'lucide-react'

import ActionMenu from '@/components/shared/action-menu'

import { useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { SaveErrorField, SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import { forbiddenMessageForRole } from '@/components/shared/role-forbidden-message'
import { useStaffRole } from '@/lib/staff-role'
import { FolderCreateError } from '@/components/shared/folder-select'
import { FileText, Plus } from 'lucide-react'
import BroadcastAssetManager, { type BroadcastAssetListLayout } from '@/components/broadcasts/broadcast-asset-manager'
import Button from '@/components/shared/button'
import Dialog from '@/components/shared/dialog'
import { OverlayDepthContext } from '@/components/shared/overlay-utils'
import { useUnsavedGuard } from '@/lib/use-unsaved-guard'
import { UnsavedLeaveDialog } from '@/lib/unsaved-leave-dialog'
import EmptyList from '@/components/shared/empty-list'
import PageSizeSelect from '@/components/shared/page-size-select'

import KpiBand from '@/components/shared/kpi-band'
import KpiCard from '@/components/shared/kpi-card'
import FolderPanel, { FOLDER_RAIL_WIDTH, type FolderPanelRow } from '@/components/shared/folder-panel'
import ListState from '@/components/shared/list-state'
import ListToolbar from '@/components/shared/list-toolbar'
import Notice from '@/components/shared/notice'
import Pagination from '@/components/shared/pagination'
import { RowMenu } from '@/components/shared/row-actions'
import StatusBadge from '@/components/shared/status-badge'
import ListDateTime from '@/components/shared/list-date-time'
import { ListLeadCell, ListLeadCol, ListLeadTh } from '@/components/shared/list-lead'
import { useListBulk } from '@/components/shared/use-list-bulk'
import { bulkFailureReason } from '@/components/shared/bulk-run-dialog'
import { DataTable, NameCell, RowNameLink, TableHeadRow, Td, Th, Tr } from '@/components/shared/table'
import { Field } from '@/components/shared/form-controls'
import { TextField } from '@/components/shared/text-field'
import TruncatedText from '@/components/shared/truncated-text'
import { ListPage } from '@/components/templates'
import { api, type BroadcastAssetKind, type BroadcastMessageAsset } from '@/lib/api'
import { formatNumber } from '@/lib/format'
import listStyles from './list.module.css'
import { withCreateFolder } from './folder-handoff'
import { KIND_CARDS, excerptOf, type Template } from './list-model'
import { useListNavigationRouter } from '@/components/shared/list-navigation'

export type AssetTableProps = {
  items: BroadcastMessageAsset[]; label: string; canMutate: boolean; lockedReason?: string
  onEdit: BroadcastAssetListLayout['onEdit']; onDelete: BroadcastAssetListLayout['onDelete']
  reload: BroadcastAssetListLayout['reload']
  /** 表に出ている範囲を決める条件（種類・検索・フォルダ・状態・件数・ページ）。変わると選択を外す。 */
  scopeKey: string
}
type NativeCarousels = {
  items: Template[]
  loading: boolean
  error: unknown
  folders: AssetFolder[]
  folderError: string
  reload: () => Promise<void>
  reloadFolders: () => Promise<void>
  onDelete: (item: Template) => void
  overlays: ReactNode
}
type CarouselListItem = BroadcastMessageAsset & { nativeTemplate?: Template }
const nativeOf = (item: BroadcastMessageAsset) => (item as CarouselListItem).nativeTemplate
const UNFILED_VALUE = 'unfiled'
type Props = {
  nativeCarousels?: NativeCarousels
  kind: BroadcastAssetKind
  accountId: string
  tabs?: ReactNode
  /** 独立した一覧（クーポン）で使う題・説明・空の文・表。渡さなければテンプレートのタブの形。 */
  page?: { title: string; help: string; emptyDescription: string; renderTable: (props: AssetTableProps) => ReactNode }
  canMutate: boolean
  lockedReason?: string
  onChanged: () => void
  onScopeGuardChange?: (guard: ((action: () => void) => void) | null) => void
  query: string
  setQuery: (value: string) => void
}
type AssetFolder = { id: string; name: string }

export default function AssetTemplatesList(props: Props) {
  return <BroadcastAssetManager kind={props.kind} onChanged={props.onChanged} onScopeGuardChange={props.onScopeGuardChange}
    renderLayout={state => <CarouselAssetLayout {...props} state={state} />} />
}

/** 同じIDが2つの保存先にあっても、一覧・操作・フォルダを取り違えない。 */
function CarouselAssetLayout({ state, ...props }: Props & { state: BroadcastAssetListLayout }) {
  const router = useListNavigationRouter()
  const native = props.kind === 'card_message' ? props.nativeCarousels : undefined
  const nativeItems: CarouselListItem[] = native?.items.map(item => ({
    id: `template:${item.id}`, kind: 'card_message', name: item.name,
    lineAccountId: item.accountId ?? null, folderId: item.folderId ? `template:${item.folderId}` : null,
    payload: { description: excerptOf(item) }, hasDraft: item.hasDraft,
    status: item.publishedAt ? (item.hasDraft ? 'published_with_draft' : 'published') : 'draft',
    createdAt: item.createdAt, updatedAt: item.updatedAt, nativeTemplate: item,
  })) ?? []
  const merged = [...state.items, ...nativeItems].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id))
  const reload = async () => { await Promise.all([state.reload(), native?.reload()]) }
  return <AssetListLayout {...props} {...state} items={merged}
    loadState={native?.error ? 'error' : native?.loading ? 'loading' : state.loadState}
    loadErrorCause={native?.error ?? state.loadErrorCause} reload={reload}
    onEdit={item => { const target = nativeOf(item); if (target) router.push(`/templates/carousel?id=${encodeURIComponent(target.id)}`); else state.onEdit(item) }}
    onDelete={item => { const target = nativeOf(item); if (target) native?.onDelete(target); else state.onDelete(item) }}
    deleteDialog={<>{state.deleteDialog}{native?.overlays}</>} />
}

function AssetListLayout({ nativeCarousels, kind, accountId, tabs, page: pageConfig, canMutate, lockedReason, query, setQuery, items, loadState,
  loadErrorCause, reload, onEdit, onDelete, onChanged, editor, deleteDialog }: Props & BroadcastAssetListLayout) {
  const staffRole = useStaffRole()
  const saveErrors = useSaveFormErrors()
  const [folders, setFolders] = useState<AssetFolder[]>([])
  const [filterMenuOpen, setFilterMenuOpen] = useState(false)
  const filterAnchor = useRef<HTMLButtonElement | null>(null)
  const [folderError, setFolderError] = useState('')
  const [folderLoading, setFolderLoading] = useState(false)
  const [folderRetry, setFolderRetry] = useState(0)
  const [folderId, setFolderId] = useState('all')
  const [status, setStatus] = useState('all')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  useEffect(() => { setPage(1) }, [query])
  const [folderOpen, setFolderOpen] = useState(false)
  const [folderName, setFolderName] = useState('')
  const [folderBusy, setFolderBusy] = useState(false)
  const [createError, setCreateError] = useState('')
  const depth = useContext(OverlayDepthContext)
  const closeFolder = () => { setFolderOpen(false); setFolderName(''); setCreateError(''); saveErrors.reset() }
  const guard = useUnsavedGuard({ dirty: folderOpen && (folderName.trim() !== '' || folderBusy), busy: folderOpen && folderBusy, onDiscard: closeFolder })
  useEffect(() => { if (!folderOpen) guard.cancelLeave() }, [folderOpen, guard.cancelLeave])
  useEffect(() => { guard.cancelLeave() }, [accountId, kind, guard.cancelLeave])
  const current = useRef({ folderOpen, folderBusy, accountId, kind, target: guard.leaveTarget })
  current.current = { folderOpen, folderBusy, accountId, kind, target: guard.leaveTarget }
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const discardAndLeave = () => {
    const target = guard.leaveTarget
    if (!alive.current || !current.current.folderOpen || current.current.folderBusy || current.current.accountId !== accountId || current.current.kind !== kind || !target || current.current.target !== target) return
    current.current.target = null
    guard.disarm(); guard.confirmLeave()
  }
  const meta = KIND_CARDS.find(card => card.key === kind)!
  useEffect(() => {
    let current = true
    setFolders([])
    setFolderError('')
    setFolderLoading(true)
    void api.broadcastMessageAssets.folders.list(accountId).then(result => {
      if (!current) return
      if (!result.success) throw new Error('folders unavailable')
      setFolders(result.data)
    }).catch(() => { if (current) setFolderError('フォルダを読み込めませんでした。') })
      .finally(() => { if (current) setFolderLoading(false) })
    return () => { current = false }
  }, [accountId, folderRetry])
  const ready = loadState === 'ready'
  const statusesKnown = items.every(item => ['published', 'published_with_draft', 'draft'].includes(item.status ?? ''))
  const visibleFolders = [...folders, ...(kind === 'card_message' ? nativeCarousels?.folders.map(folder => ({ ...folder, id: `template:${folder.id}` })) ?? [] : [])]
  const folderGroups = new Map<string, { id: string; name: string; ids: Set<string> }>()
  for (const folder of visibleFolders) {
    const id = `folder:${folder.name}`
    const group = folderGroups.get(id) ?? { id, name: folder.name, ids: new Set<string>() }
    group.ids.add(folder.id); folderGroups.set(id, group)
  }
  const inFolder = (item: BroadcastMessageAsset, id: string) => id === 'all'
    || (id === 'unfiled' ? !item.folderId : folderGroups.get(id)?.ids.has(item.folderId ?? '') === true)
  const count = (id: string) => !ready ? null : items.filter(item => inFolder(item, id)).length
  const rows: FolderPanelRow[] = [
    { id: 'all', kind: 'all', label: 'すべて', count: count('all') },
    ...[...folderGroups.values()].map(folder => ({ id: folder.id, label: folder.name, count: count(folder.id), kind: 'folder' as const })),
    { id: 'unfiled', kind: 'unfiled', label: '未分類', count: count('unfiled') },
  ]
  const filtered = items.filter(item => inFolder(item, folderId)
    && (status === 'all' || item.status === status || (status === 'published' && item.status === 'published_with_draft'))
    && `${item.name} ${assetDescription(item)}`.toLocaleLowerCase().includes(query.toLocaleLowerCase()))
  const selectedGroup = folderId !== 'all' && folderId !== 'unfiled' ? folderGroups.get(folderId) ?? null : null
  const selectedFolderName = selectedGroup?.name ?? (folderId.startsWith('folder:') ? folderId.slice('folder:'.length) : '')
  const selectedFolderId = !selectedFolderName
    ? null
    : kind === 'card_message'
      ? nativeCarousels?.folders.find((folder) => folder.name === selectedFolderName)?.id ?? null
      : folders.find((folder) => folder.name === selectedFolderName)?.id ?? null
  const createHref = withCreateFolder(meta.href, selectedFolderName ? { id: selectedFolderId, name: selectedFolderName } : null)
  const create = canMutate ? <Button variant="primary" {...(canMutate ? { href: createHref } : { disabled: true })}
    lockedReason={lockedReason}><Plus size={16} aria-hidden="true" />{meta.title}を作る</Button> : undefined
  const selectFolder = (id: string) => { setFolderId(id); setPage(1) }
  const addFolder = async () => {
    if (!canMutate || folderBusy || !folderName.trim()) return
    setFolderBusy(true)
    saveErrors.reset()
    setCreateError('')
    try {
      const result = await api.broadcastMessageAssets.folders.create(accountId, folderName.trim())
      if (!result.success) throw new FolderCreateError(result.error)
      if (!result.data) throw new Error('folder creation failed')
      setFolders(current => [...current, result.data!])
      setFolderOpen(false)
      setFolderName('')
    } catch (reason) {
      const fieldFailure = saveErrors.capture(reason)
      if (!fieldFailure) setCreateError((reason instanceof FolderCreateError ? reason.reason : '') || describeFolderFailure(reason, 'save').message)
    }
    finally { setFolderBusy(false) }
  }
  const clear = () => { setQuery(''); setStatus('all'); setFolderId('all'); setPage(1) }
  const filterChoices = [{ id: 'all', label: 'すべて', active: status === 'all', run: () => { setStatus('all'); setPage(1) } },
    { id: 'published', label: '公開中', active: status === 'published', run: () => { setStatus('published'); setPage(1) } },
    { id: 'draft', label: '下書き', active: status === 'draft', run: () => { setStatus('draft'); setPage(1) } }]
  const activeFilterLabels = filterChoices.filter(item => item.active && item.id !== 'all').map(item => item.label)
  const savedBox = <>
    <Button variant="secondary" type="button" filterActive={activeFilterLabels.length > 0}
      aria-label={activeFilterLabels.length ? `よく使う絞り込み：${activeFilterLabels.join('・')}` : 'よく使う絞り込み'}
      title={activeFilterLabels.length ? activeFilterLabels.join('・') : 'よく使う絞り込み'}
      aria-haspopup="menu" aria-expanded={filterMenuOpen}
      onClick={event => { filterAnchor.current = event.currentTarget; setFilterMenuOpen(open => !open) }}>
      <FilterBookmark size={16} aria-hidden="true" />
      {activeFilterLabels.length === 0 ? 'よく使う絞り込み' : activeFilterLabels.length === 1 ? activeFilterLabels[0] : `絞り込み（${formatNumber(activeFilterLabels.length)}件）`}
    </Button>
    <ActionMenu open={filterMenuOpen} onClose={() => setFilterMenuOpen(false)} anchorRef={filterAnchor}
      matchAnchorWidth ariaLabel="よく使う絞り込み" choiceHeading="公開の状態" items={[
        ...filterChoices.map(item => ({ id: item.id, label: item.label,
          icon: item.active ? <FilterCheck size={16} aria-hidden="true" /> : <span aria-hidden="true" />,
          onSelect: () => { setFilterMenuOpen(false); item.run() },
        })),
        ...(activeFilterLabels.length ? [{ id: 'clear-filters', label: 'すべて外す', dividerBefore: true,
          onSelect: () => { setFilterMenuOpen(false); setStatus('all'); setPage(1) },
        }] : []),
      ]} />
  </>
  const tableProps: AssetTableProps = { items: filtered.slice((page - 1) * pageSize, page * pageSize), label: meta.title, canMutate, lockedReason, onEdit, onDelete, reload, scopeKey: [kind, query, folderId, status, pageSize, page].join('|') }
  /*
   * まとめて選ぶ。読み直しの間は一覧が空になるので、直前の行を持ち続けて結果の窓と「失敗した分だけやり直す」を残す。
   * 素材のフォルダを変える口は本文の保存と1つで、公開中の素材に「未公開の変更」を作ってしまうため、
   * 「フォルダへ移す」は置き場だけを変えられるテンプレートのカルーセルにだけ出す。
   */
  const shownRows = useRef<BroadcastMessageAsset[]>([])
  if (ready) shownRows.current = tableProps.items
  const bulk = useListBulk<BroadcastMessageAsset>({
    items: pageConfig ? [] : shownRows.current,
    getId: item => item.id,
    getName: item => item.name,
    noun: meta.title,
    accountId,
    resetKey: tableProps.scopeKey,
    canEdit: canMutate,
    pending: staffRole === null,
    loading: !ready,
    onChanged: () => { void reload(); onChanged() },
    actions: [{
      key: 'move', button: 'フォルダへ移す', label: 'フォルダへ移す', onlyWhenApplies: true,
      applies: item => Boolean(nativeOf(item)),
      skipReason: 'まとめて移せない種類です。1件ずつ編集で変えられます',
      folders: [{ value: UNFILED_VALUE, label: '未分類' }, ...(nativeCarousels?.folders ?? []).map(folder => ({ value: folder.id, label: folder.name }))],
      run: async (item, { folderId: target }) => {
        try {
          const result = await api.templates.update(nativeOf(item)!.id, { folderId: target === UNFILED_VALUE ? null : target })
          if (!result.success) throw new Error('移せませんでした')
        } catch (cause) { throw new Error(bulkFailureReason(cause, '移せませんでした')) }
      },
    }, {
      key: 'delete', button: 'まとめて削除する', label: '削除する', destructive: true,
      applies: item => { const template = nativeOf(item); return !template || template.usageCount === 0 },
      skipReason: '使っている、または使用先を確かめられない物です。先に使用先を差し替えてください',
      run: async item => {
        try {
          const template = nativeOf(item)
          if (template && !(Number.isSafeInteger(template.confirmationRevision) && template.confirmationRevision! > 0)) throw new Error('今の状態を確かめられませんでした。読み直してください')
          const result = template
            ? await api.templates.bulkDelete([{ id: template.id, expectedRevision: template.confirmationRevision! }])
            : await api.broadcastMessageAssets.delete(item.id)
          if (!result.success) throw new Error('削除できませんでした')
        } catch (cause) { throw new Error(bulkFailureReason(cause, '削除できませんでした')) }
      },
    }],
  })
  return <SaveErrorScope errors={saveErrors}><ListPage title={pageConfig?.title ?? 'テンプレート'} heightMode="content" headingSize={pageConfig ? undefined : 'regular'} skeleton tableInset folderWidth={FOLDER_RAIL_WIDTH}
    help={pageConfig?.help ?? '配信などで使う、メッセージのひな形です。'} tabs={tabs}
    stats={!pageConfig ? <KpiBand>
      <KpiCard presentation="band" title="テンプレート" icon={<FileText size={16} aria-hidden="true" />} value={ready ? items.length : null} unit={ready ? '件' : ''} detail="このタブのテンプレート" loading={loadState === 'loading'} />
      <KpiCard presentation="band" title="公開中" icon={<FileText size={16} aria-hidden="true" />} value={ready && statusesKnown ? items.filter(item => item.status === 'published' || item.status === 'published_with_draft').length : null} unit={ready && statusesKnown ? '件' : ''} detail="このタブのテンプレート" loading={loadState === 'loading'} />
      <KpiCard presentation="band" title="下書き" icon={<FileText size={16} aria-hidden="true" />} value={ready && statusesKnown ? items.filter(item => item.status === 'draft').length : null} unit={ready && statusesKnown ? '件' : ''} detail="このタブのテンプレート" loading={loadState === 'loading'} />
    </KpiBand> : undefined}
    folderNav={{ rows, activeId: folderId, onSelect: selectFolder, createAction: create }}
    folders={<FolderPanel rows={rows} activeId={folderId} onSelect={selectFolder} createAction={create}
      onAddFolder={() => { if (canMutate) setFolderOpen(true) }}
      addFolderDisabled={!canMutate} addFolderLockedReason={lockedReason}>
      {folderError || nativeCarousels?.folderError ? <Notice tone="danger">{folderError || nativeCarousels?.folderError}
        <Button busy={folderLoading} busyLabel="読み込んでいます…" widthReserve="idle" onClick={() => { if (!folderLoading) setFolderRetry(value => value + 1); void nativeCarousels?.reloadFolders() }}>再読み込み</Button></Notice> : null}
    </FolderPanel>}
    toolbar={pageConfig ? <ListToolbar search={{ value: query, onChange: value => { setQuery(value); setPage(1) }, placeholder: `${meta.title}を探す` }}
      favoriteFilters={{ groups: [favoriteFilterChoices({ id: "asset-list-state", label: "公開の状態", defaultValue: "all", value: status, options: [{ value: 'all', label: 'すべて' }, { value: 'published', label: '公開中' }, { value: 'draft', label: '下書き' }], onChange: value => { setStatus(value); setPage(1) } })] }} />
      : <ListToolbar singleRow search={{ value: query, onChange: value => { setQuery(value); setPage(1) },
      placeholder: `${meta.title}を探す` }} trailing={<>{savedBox}<PageSizeSelect label={null} value={pageSize}
        onChange={value => { setPageSize(value); setPage(1) }} /></>} />}

    pagination={ready ? <Pagination page={page} pageCount={Math.ceil(filtered.length / pageSize)} correctOutOfRange
      range={{ total: filtered.length, first: (page - 1) * pageSize + 1, last: Math.min(page * pageSize, filtered.length) }}
      onPageChange={setPage} /> : undefined}
    overlays={<>{deleteDialog}{bulk.dialog}<Dialog open={folderOpen} title="フォルダを追加する"
      onCancel={() => { if (!folderBusy) closeFolder() }} onConfirm={() => void addFolder()}
      confirmLabel="追加する" confirmDisabled={!folderName.trim() || !canMutate}
      busy={folderBusy} error={createError}>
      <Field label="フォルダ名" required><SaveErrorField names={['name', 'folderName']}><TextField value={folderName}
        onChange={event => setFolderName(event.target.value)} /></SaveErrorField></Field>
    </Dialog><OverlayDepthContext.Provider value={depth + 1}><UnsavedLeaveDialog open={folderOpen && guard.leaveTarget !== null} subject="フォルダ名" onConfirm={discardAndLeave} onCancel={guard.cancelLeave} busy={folderBusy} /></OverlayDepthContext.Provider></>}>
    {editor}
    {loadState !== 'ready' ? <ListState kind={loadState === 'error' ? 'error' : 'loading'}
      error={loadState === 'error' ? loadErrorCause : undefined}
      forbiddenDescription={loadState === 'error' ? forbiddenMessageForRole(staffRole, 'store', { error: loadErrorCause }) : undefined}
      title={loadState === 'error' ? `${meta.title}を読み込めませんでした` : undefined}
      onRetry={loadState === 'error' ? () => reload() : undefined} />
      : filtered.length === 0 ? <EmptyList icon={<FileText />} title={`まだ${meta.title}がありません`}
        description={pageConfig?.emptyDescription ?? '配信などで使う内容を登録できます。'} filtered={items.length > 0 || Boolean(query) || status !== 'all'}
        onClearFilters={clear} canCreate={canMutate} lockedReason={lockedReason ?? null}
        create={{ label: `最初の${meta.title}を作る`, href: createHref }} />
        : pageConfig ? pageConfig.renderTable(tableProps) : <><AssetTable {...tableProps} bulk={bulk} />{bulk.bar}</>}
  </ListPage></SaveErrorScope>
}

function assetDescription(item: BroadcastMessageAsset): string {
  if (!item.payload || typeof item.payload !== 'object' || Array.isArray(item.payload)) return '内容を確認できません'
  return typeof item.payload.description === 'string' ? item.payload.description
    : typeof item.payload.altText === 'string' ? item.payload.altText : '—'
}

function AssetTable({ items, label, canMutate, lockedReason, onEdit, onDelete, bulk }: AssetTableProps & { bulk: ReturnType<typeof useListBulk<BroadcastMessageAsset>> }) {
  return <DataTable aria-label={`${label}一覧`}>
    <colgroup><ListLeadCol /><col /><col /><col className={listStyles.colPublish} /><col className={listStyles.colUpdated} /><col className={listStyles.colMenu} /></colgroup>
    <thead><TableHeadRow><ListLeadTh selection={bulk.pageSelection} /><Th>{label}</Th><Th>内容</Th><Th>公開</Th><Th>更新</Th>
      <Th columnKind="menu" aria-label="操作" /></TableHeadRow></thead>
    <tbody>{items.map(item => {
      const native = nativeOf(item)
      return <Tr key={item.id} selected={bulk.isSelected(item.id) || undefined}>
      <ListLeadCell selection={bulk.rowSelection(item)} />
      {native ? <NameCell name={<RowNameLink href={`/templates/${canMutate ? 'carousel' : 'detail'}?id=${encodeURIComponent(native.id)}`}
        title={native.name} onClick={event => event.stopPropagation()}><TruncatedText value={native.name} /></RowNameLink>}
        description={assetDescription(item)} /> : <Td><TruncatedText value={item.name} /></Td>}
      <Td><TruncatedText value={native ? '横にめくるカード' : assetDescription(item)} /></Td>
      <Td>{item.status ? <StatusBadge tone={item.status === 'published' || item.status === 'published_with_draft' ? 'success' : 'neutral'}>
        {item.status === 'published_with_draft' ? '未公開の変更' : item.status === 'published' ? (item.hasDraft ? '未公開の変更' : '公開中') : item.status === 'draft' ? '下書き' : '状態を確認できません'}
      </StatusBadge> : '—'}</Td>
      <Td><ListDateTime value={item.updatedAt} /></Td>
      <Td columnKind="menu">{canMutate ? <RowMenu label={`${item.name}の操作`} items={[
        { id: 'use', label: '一斉配信で使う', href: native ? `/broadcasts/new?templateId=${encodeURIComponent(native.id)}` : `/broadcasts/new?contentTemplateId=${encodeURIComponent(item.id)}`,
          disabled: !canMutate, lockedReason },
        { id: 'edit', label: '編集', disabled: !canMutate, lockedReason,
          onSelect: () => { if (canMutate) onEdit(item) } },
        { id: 'delete', label: '削除する', tone: 'danger', disabled: !canMutate, lockedReason,
          onSelect: () => { if (canMutate) onDelete(item) } },
      ]} /> : null}</Td>
    </Tr>})}</tbody>
  </DataTable>
}
