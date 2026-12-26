'use client'

import { useCallback, useState } from 'react'
import { Download, Inbox, RotateCw, UserPlus } from 'lucide-react'
import Avatar from '@/components/shared/avatar'
import Button from '@/components/shared/button'
import Checkbox from '@/components/shared/checkbox'
import { emptyValue } from '@/components/shared/empty-value'
import EntitySelect, { entityOptionMetadata } from '@/components/shared/entity-select'
import KpiBand from '@/components/shared/kpi-band'
import KpiCard from '@/components/shared/kpi-card'
import ListState from '@/components/shared/list-state'
import { ListToolbarEnd, ListToolbarFrame, ListToolbarRow, ListToolbarSearchSlot } from '@/components/shared/list-toolbar'
import Notice from '@/components/shared/notice'
import Pagination from '@/components/shared/pagination'
import { SaveErrorField } from '@/components/shared/save-form-errors'
import Select from '@/components/shared/select'
import StatusBadge from '@/components/shared/status-badge'
import { DataTable, DateCell, RowNameButton, TableHeadRow, Td, Th, Tr } from '@/components/shared/table'
import TruncatedText from '@/components/shared/truncated-text'
import { usePermissionLockReason } from '@/components/shared/use-permission-lock-reason'
import { usePageCrumbs, usePageTitle } from '@/components/shell/page-chrome'
import { ListPage, ListPager } from '@/components/templates/list-page'
import MergedPersonDetailViewV8 from '@/components/merged-person/merged-person-detail-v8'
import { mergedPersonIdOf } from '@/components/merged-person/merged-person-view'
import { useUsersSummary } from '@/components/users/use-users-summary'
import { formatDateTime, formatDay, formatNumber } from '@/lib/format'
import { knownValue } from '@/lib/known-value'
import { canManageRole, useStaffRole } from '@/lib/staff-role'
import { requestUnsavedAction } from '@/lib/unsaved-action'
import { FRIENDS_CSV_TAB_LABEL, FriendsTabs } from '@/v8/friends/friends-tabs/index'
import { useMergedUsers, USERS_PAGE_SIZE } from '@/v8/users'
import styles from './users-screen.module.css'

const UID_STATUS = {
  url_token: '要確認',
  uid: 'UIDで連携',
  solo: '未連携',
} as const

export default function UsersV8() {
  const u = useMergedUsers()
  const staffRole = useStaffRole()
  const canManage = canManageRole(staffRole)
  const isReadOnly = staffRole !== null && !canManage
  const manageLockedReason = usePermissionLockReason(canManage, 'manager')
  const [openedPersonId, setOpenedPersonId] = useState<string | null>(null)
  usePageTitle(openedPersonId ? '統合ユーザーの詳細' : '統合ユーザー')
  usePageCrumbs(openedPersonId
    ? [{ label: '友だち', href: '/friends' }, { label: '統合ユーザー', href: '/users', onSelect: () => requestUnsavedAction(() => setOpenedPersonId(null)) }]
    : [{ label: '友だち', href: '/friends' }])
  const [expanded, setExpanded] = useState<string | null>(null)

  const summary = useUsersSummary()
  const uniquePeople = summary.stats?.uniquePeople ?? null

  const pageCount = Math.max(1, Math.ceil(u.total / USERS_PAGE_SIZE))
  const linkedUidCount = u.rows.filter((row) => row.identityKeyKind === 'uid').length
  const multiAccountCount = u.rows.filter((row) => row.accounts.length > 1).length
  const hasFilters = Boolean(u.q || u.onlyDups || u.account || u.uid)

  const openPerson = useCallback((id: string) => setOpenedPersonId(id), [])

  if (openedPersonId) {
    return (
      <MergedPersonDetailViewV8
        personId={openedPersonId}
        onClose={() => setOpenedPersonId(null)}
      />
    )
  }

  return (
    <ListPage
      layout="friends"
      tableInset
      heightMode="content"
      skeleton
      boardId="ADjK8"
      headingSize="compact"
      title="統合ユーザー"
      help="結び付けて、同じ人として扱っている人の一覧です。間違えて結び付けたときは、ここで分けます。"
      readOnly={isReadOnly}
      readOnlyNeed="manager"
      actionsPresentation="buttons"
      actions={(
        <>
          <Button
            type="button"
            variant="secondary"
            onClick={() => u.setPendingForceRefresh(true)}
            disabled={u.refreshing}
            busy={u.refreshing}
            busyLabel="再計算中…"
            title="最新の状態を取得して一覧を更新"
          >
            <RotateCw size={16} aria-hidden="true" />
            再計算
          </Button>
          <Button
            variant="primary"
            href={!isReadOnly ? '/friends/identity-candidates' : undefined}
            lockedReason={manageLockedReason}
          >
            <UserPlus size={16} aria-hidden="true" />
            統合ユーザーを作る
          </Button>
        </>
      )}
      tabs={(
        <FriendsTabs
          current="merged"
          action={(
            <Button
              variant="text"
              size="inline"
              href={!isReadOnly ? '/friends/migrations' : undefined}
              lockedReason={manageLockedReason}
            >
              {FRIENDS_CSV_TAB_LABEL}
            </Button>
          )}
        />
      )}
      stats={(
        <KpiBand gridClassName="grid grid-cols-3">
          <KpiCard
            presentation="band"
            icon={<Inbox size={16} aria-hidden="true" />}
            loading={summary.status === 'loading'}
            title="統合ユーザー"
            aria-label="統合ユーザーの集計"
            value={uniquePeople}
            unit="人"
            detail={(
              <span title={summary.stats ? `紐付く友だち：${formatNumber(summary.stats.totalFollowing)}件（各アカウントの友だち登録）` : undefined}>
                {summary.status === 'loading' ? '読み込んでいます' : summary.status === 'error' ? (u.error ? '' : '読み込めませんでした') : '重複を1人にまとめた数'}
              </span>
            )}
            onRetry={summary.status === 'error' && !u.error ? () => void summary.load() : undefined}
            retryLabel="再読み込み"
          />
          <KpiCard
            presentation="band"
            icon={<Inbox size={16} aria-hidden="true" />}
            loading={u.loading}
            title="UID連携済み"
            value={u.loading || u.error ? null : linkedUidCount}
            unit="人"
            help="このページに出ている人のうち、LINE UIDを根拠にまとめている数です。"
            helpDisplay="question"
            detail={u.error ? '読み込めませんでした' : 'このページでUID確認済み'}
          />
          <KpiCard
            presentation="band"
            icon={<Inbox size={16} aria-hidden="true" />}
            loading={u.loading}
            title="複数アカウントにいる"
            value={u.loading || u.error ? null : multiAccountCount}
            unit="人"
            help="このページに出ている人のうち、2つ以上のLINEアカウントに登録がある数です。"
            helpLabel="複数アカウント"
            helpDisplay="question"
            detail={u.error ? '読み込めませんでした' : '送信前に配信先の確認が必要です'}
          />
        </KpiBand>
      )}
      notice={u.exportError ? <Notice tone="danger">{u.exportError}</Notice> : undefined}
      toolbar={(
        <ListToolbarFrame>
          <ListToolbarRow>
            <ListToolbarSearchSlot
              width={220}
              search={{
                label: '統合ユーザーを検索',
                value: u.q,
                onChange: u.setQ,
                placeholder: '名前・メール・電話で探す',
              }}
            />
            <SaveErrorField names={['uid', 'u.uid']}>
              <Select
                aria-label="UID連携で絞り込む"
                label="UID連携"
                size="content"
                value={u.uid}
                onChange={u.setUid}
                options={[
                  { value: '', label: 'すべて' },
                  { value: 'linked', label: '連携済み' },
                  { value: 'unlinked', label: '未連携・要確認' },
                ]}
              />
            </SaveErrorField>
            <SaveErrorField names={['account', 'u.account']}>
              <EntitySelect
                kind="line_account"
                aria-label="所属アカウントで絞り込む"
                label="所属アカウント"
                valuePrefix="所属アカウント"
                size="content"
                value={u.account}
                onChange={u.setAccount}
                options={[
                  { value: '', label: '所属アカウント：すべて' },
                  ...u.accountOptions.map((a) => ({ ...entityOptionMetadata(a), value: a.id, label: a.name })),
                ]}
              />
            </SaveErrorField>
            <SaveErrorField names={['onlyDups', 'u.onlyDups', 'only_dups', 'u.only_dups']}>
              <Checkbox
                checked={u.onlyDups}
                onCheckedChange={u.setOnlyDups}
              >
                複数アカウントのみ
              </Checkbox>
            </SaveErrorField>
            <ListToolbarEnd>
              <span className={styles.countText} aria-label="表示件数">
                {u.loading && u.total === 0 ? '更新中…' : u.error ? '—人' : `${formatNumber(u.total)}人`}
              </span>
              <Button
                type="button"
                variant="secondary"
                onClick={() => { if (!isReadOnly) void u.exportCsv() }}
                disabled={u.exporting}
                lockedReason={manageLockedReason}
                busy={u.exporting}
                busyLabel="書き出し中…"
              >
                <Download size={16} aria-hidden="true" />
                CSVで書き出す
              </Button>
            </ListToolbarEnd>
          </ListToolbarRow>
        </ListToolbarFrame>
      )}
      pagination={u.total > 0 && !u.error ? (
        <ListPager>
          <span className={styles.countText}>
            {`${formatNumber(u.total)}人中 ${formatNumber((u.page - 1) * USERS_PAGE_SIZE + 1)}〜${formatNumber(Math.min(u.page * USERS_PAGE_SIZE, u.total))}人`}
          </span>
          <Pagination
            page={u.page}
            pageCount={pageCount}
            onPageChange={u.setPage}
            disabled={u.loading}
            ariaLabel="統合ユーザーのページ"
          />
        </ListPager>
      ) : null}
    >
      <DataTable aria-label="統合ユーザーの一覧">
        <colgroup>
          <col className={styles.colPerson} />
          <col />
          <col className={styles.colState} />
          <col className={styles.colDate} />
          <col className={styles.colAction} />
        </colgroup>
        <thead>
          <TableHeadRow>
            <Th>統合ユーザー</Th>
            <Th>結び付いた友だち</Th>
            <Th>状態</Th>
            <Th>最終接触</Th>
            <Th showActionLabel>操作</Th>
          </TableHeadRow>
        </thead>
        <tbody>
          {u.error ? (
            <tr>
              <td colSpan={5} className={styles.stateCell}>
                <ListState
                  kind="error"
                  title="統合ユーザーを読み込めませんでした"
                  onRetry={() => { void u.load(); if (summary.status === 'error') void summary.load() }}
                />
              </td>
            </tr>
          ) : u.loading && u.rows.length === 0 ? (
            <tr>
              <td colSpan={5} className={styles.stateCell}>
                <ListState kind="loading" title="統合ユーザーを読み込んでいます" />
              </td>
            </tr>
          ) : u.rows.length === 0 ? (
            <tr>
              <td colSpan={5} className={styles.stateCell}>
                <ListState
                  kind="empty"
                  emptyPreset={hasFilters ? 'filtered' : 'readonly'}
                  title={hasFilters ? '条件に合う統合ユーザーはありません' : '統合ユーザーはまだありません'}
                  description={hasFilters ? '検索や絞り込みを外すと、すべて出ます。' : 'LINEで友だちになった人や結び付けた人がここに並びます。'}
                  action={hasFilters ? (
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => { u.setQ(''); u.setOnlyDups(false); u.setAccount(''); u.setUid(''); u.setPage(1) }}
                    >
                      条件を外す
                    </Button>
                  ) : undefined}
                />
              </td>
            </tr>
          ) : u.rows.flatMap((row) => {
            const personId = mergedPersonIdOf(row)
            const accountsSummary = `${row.accounts.length}（${row.accounts.map((a) => a.accountName).join('・')}）`
            const contactText = row.emails[0] ?? row.phones[0] ?? emptyValue('unknown')
            const main = (
              <Tr key={row.identityKey} onOpen={personId ? () => openPerson(personId) : undefined}>
                <Td>
                  <div className={styles.person}>
                    <Avatar name={row.displayName ?? '？'} src={row.pictureUrl} size={24} />
                    <div className={styles.personText}>
                      {personId ? (
                        <RowNameButton
                          onClick={() => openPerson(personId)}
                          title={row.displayName || '名前なし'}
                          data-qa-open="Hn9eE"
                        >
                          {row.displayName || '名前なし'}
                        </RowNameButton>
                      ) : (
                        <span className={styles.personName} title={row.displayName || undefined}>
                          {row.displayName || emptyValue('unknown')}
                        </span>
                      )}
                      <TruncatedText className={styles.personSub} value={contactText} />
                    </div>
                  </div>
                </Td>
                <Td>
                  <TruncatedText value={accountsSummary} />
                </Td>
                <Td>
                  <span className={styles.badges}>
                    <StatusBadge
                      tone={row.identityKeyKind === 'url_token' ? 'warning' : row.identityKeyKind === 'uid' ? 'success' : 'neutral'}
                      size="compact"
                    >
                      {knownValue<string>(UID_STATUS, row.identityKeyKind, '状態を確認できません')}
                    </StatusBadge>
                    {row.isDuplicate ? (
                      <StatusBadge tone="warning" size="compact">要確認</StatusBadge>
                    ) : null}
                  </span>
                </Td>
                <DateCell>{formatDateTime(row.lastActivityAt)}</DateCell>
                <Td>
                  {personId ? (
                    <Button type="button" variant="text" size="inline" align="start" onClick={() => openPerson(personId)}>
                      詳細を見る →
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      variant="text"
                      size="inline"
                      align="start"
                      onClick={() => setExpanded((current) => (current === row.identityKey ? null : row.identityKey))}
                    >
                      {expanded === row.identityKey ? '閉じる' : '開く'}
                    </Button>
                  )}
                </Td>
              </Tr>
            )
            if (expanded !== row.identityKey || personId) return [main]
            return [
              main,
              <Tr key={`${row.identityKey}-detail`}>
                <Td colSpan={5}>
                  <div className={styles.detailGrid}>
                    <div>
                      <p className={styles.detailHeading}>登録アカウント</p>
                      <ul className={styles.accountList}>
                        {row.accounts.map((a) => (
                          <li key={a.friendId} className={styles.accountItem}>
                            <StatusBadge tone={a.isFollowing ? 'success' : 'neutral'} size="compact">
                              {a.isFollowing ? '友だち' : 'ブロック・削除'}
                            </StatusBadge>
                            <span className={styles.accountName}>{a.accountName}</span>
                            <span>{`登録: ${formatDay(new Date(a.joinedAt))}`}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                    <div className={styles.contactLines}>
                      {row.emails.length > 0 ? <p>{`メール（フォーム回答）：${row.emails.join(', ')}`}</p> : null}
                      {row.phones.length > 0 ? <p>{`電話（フォーム回答）：${row.phones.join(', ')}`}</p> : null}
                      {row.xUsername ? <p>{`X：@${row.xUsername}`}</p> : null}
                    </div>
                  </div>
                </Td>
              </Tr>,
            ]
          })}
        </tbody>
      </DataTable>
    </ListPage>
  )
}
