'use client'


import { useEffect, useRef, useState } from 'react'
import KpiCard from '@/components/shared/kpi-card'
import { Plus } from 'lucide-react'
import { useListNavigationRouter as useRouter } from '@/components/shared/list-navigation'
import Button from '@/components/shared/button'
import PermissionGatedButton from '@/components/shared/permission-gated-button'
import { usePermissionLockReason } from '@/components/shared/use-permission-lock-reason'
import { ListToolbarEnd, ListToolbarFrame, ListToolbarRow } from '@/components/shared/list-toolbar'
import Notice from '@/components/shared/notice'
import RadioCard, { RadioCardGroup } from '@/components/shared/radio-card'
import OperationTargetSummary from '@/components/shared/operation-target-summary'
import { japaneseDetailOf } from '@/components/shared/api-error-message'
import ReadOnlyNotice from '@/components/shared/read-only-notice'
import SectionHeader from '@/components/shared/section-header'
import { DataTable, TableHeadRow, Td, Th, Tr, ActionCell, NameCell, RowNameButton, StatusCell } from '@/components/shared/table'
import { useAccount } from '@/contexts/account-context'
import { formatCount, formatNumber, formatYen } from '@/lib/format'
import { canManageRole, useStaffRole } from '@/lib/staff-role'
import { ApiError, fetchApi } from '@/lib/api'
import { restaurantTestApi, type RestaurantMenuItem } from '@/lib/restaurant-test-api'
import { RestaurantShell, QuietError, StatRow, Status, type RestaurantV8Context } from '@/v8/restaurant/booking-kit/public/shell/index'
import { DialogNote, RowMore, RsDialog } from '@/v8/restaurant/booking-kit/public/parts/index'
import styles from './menu.module.css'
import { courseDurationLabel, coursesHiddenForMissingDuration } from './course-duration'
import { formatDateTime as polishFormatDateTime } from '@/lib/format'
import TruncatedText from '@/components/shared/truncated-text'
import { emptyValue } from '@/components/shared/empty-value'

/*
 * ★V8 メニュー管理（板 ・停止の確認 ・追加と変更 ）。
 *
 * 数5（全メニュー・コース・単品・開始待ち・アレルギー登録）→ メニュー一覧の枠
 * （頭に追加ボタン・「…」の決まりの帯・表）。行末は「…」、アーカイブだけ「再開」。
 * 追加・変更は同じ窓、停止は確認の窓。データの口・送る形は今の画面
 * （app/restaurant-test/v8/menu.tsx）と同じ。動きは BEHAVIOR.md。
 */

export function safeArray(value: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value)
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

export function periodLabel(periods: string[]): string {
  return periods.map((period) => (period === 'lunch' ? 'ランチ' : 'ディナー')).join('・') || emptyValue('unknown')
}

function MenuBoard({ ctx }: { ctx: RestaurantV8Context }) {
  const { data, store, busy, mutate, reload } = ctx
  const { selectedAccountId } = useAccount()
  const loadedAccount = useRef({ data, id: selectedAccountId })
  if (loadedAccount.current.data !== data) loadedAccount.current = { data, id: selectedAccountId }
  const dataIsCurrent = loadedAccount.current.id === selectedAccountId
  const role = useStaffRole()
  /* 閲覧のみ権限には、追加・変更・停止・再開のボタンを置かない。 */
  const canEdit = canManageRole(role)
  const lockReason = usePermissionLockReason(canEdit)
  const rows = store ? data.menuItems.filter((row) => row.store_id === store.id) : data.menuItems
  const legacyPending = rows.some((item) => item.priceChangeStatus === 'pending')
  const scheduledPrices = rows.filter((item) => item.status === 'active' && item.pendingPrice != null && item.priceChangeStatus === 'approved')
  /* 所要時間が空のせいでお客さまの予約画面に出ないコース。数え方は予約の候補の条件に合わせる。 */
  const missingDuration = coursesHiddenForMissingDuration(rows, data.stores)
  const [stopId, setStopId] = useState('')
  const [deleteId, setDeleteId] = useState('')
  const [deleteError, setDeleteError] = useState('')
  const [confirmedRevision, setConfirmedRevision] = useState<number | null>(null)
  const [refreshConfirmation, setRefreshConfirmation] = useState<{kind: 'stop' | 'delete'; id: string; scope: string; previous: typeof data} | null>(null)
  const [confirmationError, setConfirmationError] = useState('')
  const [confirmationScope, setConfirmationScope] = useState('')
  const scopeKey = JSON.stringify([selectedAccountId, store?.id ?? null])
  const scopeVersion = useRef({ key: scopeKey, generation: 0 })
  if (scopeVersion.current.key !== scopeKey) scopeVersion.current = { key: scopeKey, generation: scopeVersion.current.generation + 1 }
  const currentScope = JSON.stringify([scopeKey, scopeVersion.current.generation])
  useEffect(() => {
    if (!refreshConfirmation) return
    if (refreshConfirmation.scope !== currentScope) { setRefreshConfirmation(null); return }
    if (refreshConfirmation.previous === data || !dataIsCurrent) return
    const latest = data.menuItems.find(item => item.id === refreshConfirmation.id && item.store_id === store?.id)
    if (latest && Number.isSafeInteger(latest.confirmation_revision) && latest.confirmation_revision > 0) {
      setConfirmationScope(currentScope); setConfirmedRevision(latest.confirmation_revision)
      setConfirmationError('内容が変わりました。最新の内容を確認してください。')
      if (refreshConfirmation.kind === 'stop' && latest.status !== 'archived') setStopId(latest.id)
      if (refreshConfirmation.kind === 'delete') setDeleteId(latest.id)
    }
    setRefreshConfirmation(null)
  }, [refreshConfirmation, data, dataIsCurrent, currentScope, store?.id])
  const stopping = dataIsCurrent && confirmationScope === currentScope ? rows.find((row) => row.id === stopId) : undefined
  const deleting = dataIsCurrent && confirmationScope === currentScope ? rows.find((row) => row.id === deleteId) : undefined
  /* 追加・変更はモーダルではなく専用の1枚の編集ページ（mauOC）で行う。 */
  const router = useRouter()
  /* ［メニューを作る］は、まずコースか単品かを選ぶ（A31）。単品は予約で選べないが、同じメニューの表に入れる。 */
  const [choosing, setChoosing] = useState(false)
  const [newKind, setNewKind] = useState<'course' | 'a_la_carte'>('course')
  const openNew = () => { setNewKind('course'); setChoosing(true) }
  const startNew = () => {
    const query = new URLSearchParams()
    if (store) query.set('store', store.id)
    if (newKind === 'a_la_carte') query.set('kind', 'a_la_carte')
    setChoosing(false)
    router.push(`/restaurant-test/menu/edit${query.size ? `?${query}` : ''}`)
  }
  const openEdit = (item: RestaurantMenuItem) => router.push(`/restaurant-test/menu/edit?id=${encodeURIComponent(item.id)}`)

  const isSameScope = (capturedScope: string) => JSON.stringify([scopeVersion.current.key, scopeVersion.current.generation]) === capturedScope

  const stop = (item: RestaurantMenuItem) => {
    if (busy || !selectedAccountId || !dataIsCurrent || !confirmedRevision || !isSameScope(confirmationScope)) return
    const capturedScope = currentScope
    void mutate(
      async () => {
        try { await restaurantTestApi.updateMenu(selectedAccountId, item.id, { status: 'archived', expectedVersion: confirmedRevision }) }
        catch (error) {
          if (error instanceof ApiError && error.code === 'menu_confirmation_conflict') {
            if (isSameScope(capturedScope)) { setStopId(''); setConfirmedRevision(null); setRefreshConfirmation({kind:'stop',id:item.id,scope:capturedScope,previous:data}); await reload() }
            throw new QuietError()
          }
          throw error
        }
      },
      'メニューを保管しました。予約履歴の参照は残ります。',
    ).then((ok) => { if (ok && isSameScope(capturedScope)) setStopId('') })
  }

  /* 参照の有無は削除時にサーバで判定する。 */
  const remove = (item: RestaurantMenuItem) => {
    if (busy || !selectedAccountId || !dataIsCurrent || !confirmedRevision || !isSameScope(confirmationScope)) return
    const capturedScope = currentScope
    void mutate(
      async () => {
        try { await fetchApi(`/api/restaurant-test/menus/${encodeURIComponent(item.id)}?account_id=${encodeURIComponent(selectedAccountId)}`, { method: 'DELETE', body: JSON.stringify({ expectedVersion: confirmedRevision }) }) }
        catch (error) {
          if (error instanceof ApiError && error.code === 'menu_confirmation_conflict') {
            if (isSameScope(capturedScope)) { setDeleteId(''); setConfirmedRevision(null); setRefreshConfirmation({kind:'delete',id:item.id,scope:capturedScope,previous:data}); await reload() }
            throw new QuietError()
          }
          if (isSameScope(capturedScope)) setDeleteError(japaneseDetailOf(error) || '削除できませんでした。')
          throw new QuietError()
        }
      },
      'メニューを削除しました。',
    ).then((ok) => { if (ok && isSameScope(capturedScope)) setDeleteId('') })
  }

  const resume = (item: RestaurantMenuItem) => {
    if (busy || !selectedAccountId || !dataIsCurrent || !Number.isSafeInteger(item.confirmation_revision) || item.confirmation_revision < 1) return
    const capturedScope = currentScope
    void mutate(
      async () => {
        try { await restaurantTestApi.updateMenu(selectedAccountId, item.id, { status: 'active', expectedVersion: item.confirmation_revision }) }
        catch (error) {
          if (error instanceof ApiError && error.code === 'menu_confirmation_conflict' && isSameScope(capturedScope)) await reload()
          throw error
        }
      },
      'メニューを再開しました。',
    )
  }

  return (
    <>
      {!canEdit ? <ReadOnlyNotice /> : null}
      <StatRow>
        <KpiCard title="全メニュー" value={rows.length} unit="件" detail="公開・下書き・アーカイブ" detailLayout="single" presentation="band" />
        <KpiCard title="コース" value={rows.filter((item) => item.kind === 'course').length} unit="件" detail="予約時に選択" detailLayout="single" presentation="band" />
        <KpiCard title="単品" value={rows.filter((item) => item.kind !== 'course').length} unit="件" detail="アラカルト" detailLayout="single" presentation="band" />
        <KpiCard title="開始待ち" value={scheduledPrices.length} unit="件" detail="確定済みの新価格" detailLayout="single" presentation="band" />
      </StatRow>
      {/* R11: 帯は4枚まで。5つ目は帯の下に共通の案内帯で示す。 */}
      <Notice tone="info">{`アレルギー登録 ${formatNumber(rows.filter((item) => safeArray(item.allergens_json).length > 0).length)} 件 注意品目あり`}</Notice>
      {missingDuration.length ? (
        <Notice
          tone="warn"
          heading={`所要時間が未設定のコースが ${formatCount(missingDuration.length, '件')}あります`}
          action={<PermissionGatedButton allowed={canEdit} onClick={() => { if (dataIsCurrent) openEdit(missingDuration[0]) }}>所要時間を設定する</PermissionGatedButton>}
        >
          お客さまの予約画面には、所要時間を設定したコースだけが出ます。
        </Notice>
      ) : null}
      {legacyPending ? (
        <Notice
          tone="warn"
          action={canEdit ? <Button onClick={() => router.push('/restaurant-test/approvals')}>以前の申請を確認する</Button> : undefined}
        >
          {canEdit ? '以前の価格変更申請が残っています。' : '以前の価格変更申請が残っています。管理者に確認を依頼してください。'}
        </Notice>
      ) : null}
      <ListToolbarFrame singleRow>
        <ListToolbarRow>
          <SectionHeader
            title="メニュー一覧"
            helpLabel="メニュー一覧の説明"
            help={canEdit ? '予約台帳・Google投稿・LINEカードで同じマスターを参照します。価格変更は保存時に確定し、指定した開始日時から新価格になります。「…」から変更・停止・再開・削除ができます。参照中のメニューは削除できません。' : 'メニューの内容と価格を確認できます。'}
          />
          {/* 開店準備ガイド⑥の手順1/3（枠14 sIFft）の光らせる先。 */}
          <ListToolbarEnd>
            <PermissionGatedButton data-guide-anchor="menu.create" allowed={canEdit} variant="primary" onClick={openNew}>
              <Plus size={16} aria-hidden="true" />メニューを作る
            </PermissionGatedButton>
          </ListToolbarEnd>
        </ListToolbarRow>
      </ListToolbarFrame>
      <DataTable label="メニュー一覧" columnSizing="content">
        <thead>
          <TableHeadRow>
            <Th grow>メニュー</Th>
            <Th>種類</Th>
            <Th align="right">価格</Th>
            <Th collapseAt="narrow">提供時間</Th>
            <Th collapseAt="narrow">所要時間</Th>
            <Th className={styles.colAllergy}>アレルギー</Th>
            <Th>状態</Th>
            <Th columnKind="menu">操作</Th>
          </TableHeadRow>
        </thead>
        <tbody>
          {rows.map((item) => {
            const archived = item.status === 'archived'
            const draftItem = item.status === 'draft'
            const pending = item.status === 'active' && item.pendingPrice != null
            const allergens = safeArray(item.allergens_json)
            const pendingSummary = pending
              ? `${item.priceChangeStatus === 'approved' ? '変更後' : '申請価格'} ${formatYen(item.pendingPrice ?? 0)}・${item.pendingEffectiveAt ? polishFormatDateTime(new Date(item.pendingEffectiveAt)) : '日時未定'}`
              : null
            return (
              <Tr data-row-id={item.id} key={item.id} onOpen={() => openEdit(item)}>
                <NameCell grow name={<RowNameButton title={item.name} onClick={() => openEdit(item)}>{item.name}</RowNameButton>} />
                <Td>{item.kind === 'course' ? 'コース' : '単品'}</Td>
                <Td align="right">{formatYen(item.price)}</Td>
                <Td collapseAt="narrow">{periodLabel(safeArray(item.service_periods_json))}</Td>
                <Td collapseAt="narrow">{courseDurationLabel(item)}</Td>
                <Td className={styles.colAllergy}><TruncatedText value={allergens.join('・') || emptyValue('none')} /></Td>
                <StatusCell
                  primary={
                    pending ? (
                      <span title={`新価格 ${formatYen(item.pendingPrice ?? 0)}${item.pendingEffectiveAt ? `・${polishFormatDateTime(new Date(item.pendingEffectiveAt))}から` : ''}`}>
                        <Status value="pending" label={item.priceChangeStatus === 'approved' ? '開始待ち' : '申請中'} />
                      </span>
                    ) : (
                      <Status value={archived ? 'archived' : draftItem ? 'draft' : item.status === 'paused' ? 'paused' : 'active'} label={archived ? '停止中' : undefined} />
                    )
                  }
                >
                  {pendingSummary ? <TruncatedText className={styles.pendingPrice} value={pendingSummary} /> : null}
                </StatusCell>
                <ActionCell>
                  {canEdit || lockReason ? (
                    <span className={styles.rowActions}>
                      {archived ? <PermissionGatedButton allowed={canEdit} disabled={busy || !dataIsCurrent} onClick={() => resume(item)}>再開</PermissionGatedButton> : null}
                      <RowMore
                        subject={`メニュー「${item.name}」`}
                        lockedReason={canEdit ? undefined : lockReason}
                        items={[
                          { id: 'edit', label: '変更', onSelect: () => openEdit(item) },
                          ...(archived
                            ? [{ id: 'resume', label: '再開', onSelect: () => resume(item) }]
                            : draftItem ? [] : [{ id: 'stop', label: '停止', onSelect: () => { if (dataIsCurrent) { setConfirmationScope(currentScope); setConfirmedRevision(item.confirmation_revision); setConfirmationError(''); setStopId(item.id) } } }]),
                          { id: 'delete', label: '削除', tone: 'danger' as const, dividerBefore: true, onSelect: () => { if (dataIsCurrent) { setConfirmationScope(currentScope); setConfirmedRevision(item.confirmation_revision); setConfirmationError(''); setDeleteError(''); setDeleteId(item.id) } } },
                        ]}
                      />
                    </span>
                  ) : null}
                </ActionCell>
              </Tr>
            )
          })}
        </tbody>
      </DataTable>
      <RsDialog
        open={choosing}
        title="どちらを作りますか？"
        width={480}
        top={300}
        onCancel={() => setChoosing(false)}
        actions={(
          <>
            <Button onClick={() => setChoosing(false)}>キャンセル</Button>
            <Button variant="primary" onClick={startNew}>次へ</Button>
          </>
        )}
      >
        <RadioCardGroup legend="作るメニューの種類">
          <RadioCard variant="compact" name="menu-new-kind" value="course" checked={newKind === 'course'} onChange={() => setNewKind('course')}
            title="コース" note="所要時間・お支払いを決めて、予約で選べます" />
          <RadioCard variant="compact" name="menu-new-kind" value="a_la_carte" checked={newKind === 'a_la_carte'} onChange={() => setNewKind('a_la_carte')}
            title="単品" note="名前・値段・提供時間・アレルギーを決めます" />
        </RadioCardGroup>
      </RsDialog>
      <RsDialog
        open={Boolean(stopping)}
        title="このメニューを停止しますか？"
        width={480}
        top={300}
        busy={busy}
        designNode="MV5Os"
        onCancel={() => setStopId('')}
        actions={(
          <>
            <Button onClick={() => setStopId('')} disabled={busy}>キャンセル</Button>
            <Button variant="danger" disabled={busy} onClick={() => { if (stopping) stop(stopping) }}>停止する</Button>
          </>
        )}
      >
        <p className={styles.stopName}>{stopping?.name}</p>
        <OperationTargetSummary accounts={[{ id: selectedAccountId ?? '' }]} store={{ id: stopping?.store_id ?? '', name: data.stores.find((entry) => entry.id === stopping?.store_id)?.name }} />
        <DialogNote>メニューは保管され、予約履歴の参照は残ります。後で再開できます。</DialogNote>
        {confirmationError ? <Notice tone="warn">{confirmationError}</Notice> : null}
      </RsDialog>
      <RsDialog
        open={Boolean(deleting)}
        title="このメニューを削除しますか？"
        width={480}
        top={300}
        busy={busy}
        onCancel={() => setDeleteId('')}
        actions={(
          <>
            <Button onClick={() => setDeleteId('')} disabled={busy}>キャンセル</Button>
            <Button variant="danger" disabled={busy} onClick={() => { if (deleting) remove(deleting) }}>削除する</Button>
          </>
        )}
      >
        <p className={styles.stopName}>{deleting?.name}</p>
        <OperationTargetSummary accounts={[{ id: selectedAccountId ?? '' }]} store={{ id: deleting?.store_id ?? '', name: data.stores.find((entry) => entry.id === deleting?.store_id)?.name }} />
        <DialogNote>予約や設定で使われていないメニューだけ削除できます。元に戻せません。</DialogNote>
        {confirmationError ? <Notice tone="warn">{confirmationError}</Notice> : null}
        {deleteError ? <Notice tone="danger">{deleteError}</Notice> : null}
      </RsDialog>
    </>
  )
}

export default function MenuPage() {
  return (
    <RestaurantShell headingInset="none" boardId="MJoJR" title="メニュー管理" description="コースと単品、価格、アレルギー、提供時間帯を管理します。">
      {(ctx) => <MenuBoard ctx={ctx} />}
    </RestaurantShell>
  )
}
