'use client'

import { Inbox, Info, RotateCw } from 'lucide-react'
import { isForbidden, loadFailureCopy } from '@/components/shared/api-error-message'
import Avatar from '@/components/shared/avatar'
import Button from '@/components/shared/button'
import { EmptyCell, emptyValue } from '@/components/shared/empty-value'
import KpiBand from '@/components/shared/kpi-band'
import KpiCard from '@/components/shared/kpi-card'
import Link from '@/components/shared/list-navigation'
import ListState from '@/components/shared/list-state'
import { ListToolbarEnd, ListToolbarFrame, ListToolbarRow, ListToolbarSearchSlot } from '@/components/shared/list-toolbar'
import Notice from '@/components/shared/notice'
import Pagination from '@/components/shared/pagination'
import { SaveErrorField } from '@/components/shared/save-form-errors'
import Select from '@/components/shared/select'
import StatusBadge from '@/components/shared/status-badge'
import { DataTable, DateCell, TableHeadRow, Td, Th, Tr } from '@/components/shared/table'
import TextLink from '@/components/shared/text-link'
import TruncatedText from '@/components/shared/truncated-text'
import { usePermissionLockReason } from '@/components/shared/use-permission-lock-reason'
import { usePageCrumbs, usePageTitle } from '@/components/shell/page-chrome'
import { ListPage, ListPagePagination, ListPageSection } from '@/components/templates/list-page'
import { formatDateTime, formatNumber } from '@/lib/format'
import { canManageRole, useStaffRole } from '@/lib/staff-role'
import DuplicatesStatsNotice from '../../v8/duplicates/duplicates-stats-notice/index'
import { CANDIDATE_PAGE_SIZE, formatRelative, useDuplicatesData } from '@/v8/friends/public/duplicates-use-duplicates-data/index'
import { FRIENDS_CSV_TAB_LABEL, FriendsTabs } from '@/v8/friends/friends-tabs/index'
import styles from './list-screen.module.css'

const CONFIDENCE_LABEL = { very_high: '最高', high: '高', medium: '中', low: '低' } as const

export default function DuplicatesV8() {
  usePageTitle('重複検出')
  usePageCrumbs([{ label: '友だち', href: '/friends' }])
  const d = useDuplicatesData()
  const staffRole = useStaffRole()
  const canManage = canManageRole(staffRole)
  const isReadOnly = staffRole !== null && !canManage
  const manageLockedReason = usePermissionLockReason(canManage, 'manager')

  const candidatePageCount = Math.max(1, Math.ceil(d.candidateTotal / CANDIDATE_PAGE_SIZE))
  const rangeStart = d.candidateTotal === 0 ? 0 : (d.page - 1) * CANDIDATE_PAGE_SIZE + 1
  const rangeEnd = Math.min(d.page * CANDIDATE_PAGE_SIZE, d.candidateTotal)
  const filtering = !d.unfilteredCandidates

  const kpiCandidateDetail =
    d.statusCounts !== null
      ? `未確認 ${formatNumber(d.statusCounts.pending ?? 0)}・保留 ${formatNumber(d.statusCounts.deferred ?? 0)}`
      : d.duplicateDetail

  const infoNotice = (
    <Notice tone="info" icon={<Info size={16} aria-hidden="true" />}>
      <span>
        自動では結び付けません。確定済みID・連携UID・メール／電話の一致は強い根拠、
        プロフィール画像や名前だけの一致は候補として出します。確認後も元のLINE友だちデータは残ります。
      </span>
    </Notice>
  )
  const statsNotice = !d.data || isForbidden(d.statsFailure) ? (
    d.statsFailure ? <DuplicatesStatsNotice failure={d.statsFailure} onRetry={() => void d.load()} /> : null
  ) : d.error ? (
    <Notice tone="warn" role="status" action={<Button type="button" onClick={() => void d.load()}>もう一度</Button>}>
      再計算できませんでした。表示中の数字は前回の集計です。
    </Notice>
  ) : null

  return (
    <ListPage
      layout="friends"
      tableInset
      heightMode="content"
      skeleton
      boardId="hn6Y8"
      headingSize="compact"
      title="重複検出"
      help="重複の可能性を検出します。自動統合はしません。"
      readOnly={isReadOnly}
      readOnlyNeed="manager"
      actionsPresentation="buttons"
      actions={(
        <Button
          type="button"
          variant="secondary"
          onClick={() => { if (!isReadOnly) void d.detect() }}
          disabled={d.refreshing}
          lockedReason={manageLockedReason}
          busy={d.refreshing}
          busyLabel="再検出中…"
        >
          <RotateCw size={16} aria-hidden="true" />
          重複を再検出
        </Button>
      )}
      tabs={(
        <FriendsTabs
          current="duplicates"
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
        <>
          {infoNotice}
          <KpiBand data-design-node="G9C4Uw" gridClassName="grid grid-cols-4">
            <KpiCard
              presentation="band"
              icon={<Inbox size={16} aria-hidden="true" />}
              loading={d.loading}
              title="重複候補"
              value={null}
              valueText={d.duplicateTotalText.replace(/組$/u, '')}
              valueTextWithUnit={/組$/u.test(d.duplicateTotalText)}
              unit="組"
              detail={d.loading && d.statusCounts === null ? '' : kpiCandidateDetail}
            />
            <KpiCard
              presentation="band"
              icon={<Inbox size={16} aria-hidden="true" />}
              loading={d.loading}
              title="確認済み"
              value={d.statusCounts !== null ? d.statusCounts.linked ?? 0 : null}
              unit="組"
              help="統合ユーザーに紐付け済みの組数です"
              helpDisplay="question"
              detail={d.statusCounts !== null ? '統合ユーザーに紐付け済みの組数です' : d.loading ? '' : '読み込めませんでした'}
            />
            <KpiCard
              presentation="band"
              icon={<Inbox size={16} aria-hidden="true" />}
              loading={d.loading}
              title="重複配信の削減"
              value={null}
              unit=""
              help="配信前プレビューの実績を接続したあと、重複分を除いた削減の見込みをここに表示します。"
              helpDisplay="question"
              detail="配信実績の接続を待っています"
            />
            <KpiCard
              presentation="band"
              icon={<Inbox size={16} aria-hidden="true" />}
              loading={d.loading}
              title="1配信あたりの無駄"
              value={null}
              valueText={d.data ? `¥${formatNumber(d.data.wastedPerBroadcastYen)}` : '—'}
              unit=""
              help="重複している友だち登録の数に1通あたりの単価を掛けた見積りです。実際に送った配信の実績ではありません。"
              helpDisplay="question"
              detail={d.data ? `¥${formatNumber(d.data.msgUnitYen)}/通の見積り` : d.loading ? '' : '読み込めませんでした'}
            />
          </KpiBand>
        </>
      )}
      notice={statsNotice}
      toolbar={(
        <ListToolbarFrame>
          <ListToolbarRow>
            <ListToolbarSearchSlot
              width={220}
              search={{
                label: '名前・メール・電話で探す',
                value: d.query,
                onChange: d.setQuery,
                placeholder: '名前・メール・電話で探す',
              }}
            />
            <SaveErrorField names={['status', 'd.status']}>
              <Select
                aria-label="状態で絞り込む"
                label="状態"
                size="content"
                value={d.status}
                onChange={d.setStatus}
                options={[
                  { value: '', label: 'すべて' },
                  { value: 'pending', label: '未確認' },
                  { value: 'linked', label: '確認済み' },
                  { value: 'deferred', label: '保留' },
                  { value: 'different', label: '別人' },
                ]}
              />
            </SaveErrorField>
            <ListToolbarEnd>
              <span className={styles.trailingMeta} aria-label="表示件数">
                {d.data?.computedAt ? (
                  <span className={styles.metaText}>{`${formatRelative(d.data.computedAt)}に見直した`}</span>
                ) : null}
                <span className={styles.countText}>
                  {d.candidatesLoading && d.candidateTotal === 0 ? '更新中…' : `${formatNumber(d.candidateTotal)}組`}
                </span>
              </span>
            </ListToolbarEnd>
          </ListToolbarRow>
        </ListToolbarFrame>
      )}
    >
      <DataTable aria-label="重複の候補">
        <colgroup>
          <col />
          <col className={styles.colConfidence} />
          <col className={styles.colEvidence} />
          <col className={styles.colAccount} />
          <col className={styles.colDate} />
          <col className={styles.colAction} />
        </colgroup>
        <thead>
          <TableHeadRow>
            <Th>候補</Th>
            <Th>確からしさ</Th>
            <Th>一致した根拠</Th>
            <Th>アカウント</Th>
            <Th>最終更新</Th>
            <Th showActionLabel>操作</Th>
          </TableHeadRow>
        </thead>
        <tbody>
          {d.candidateError ? (
            <tr>
              <td colSpan={6} className={styles.stateCell}>
                <ListState
                  kind={isForbidden(d.candidateFailure) ? 'forbidden' : 'error'}
                  title={isForbidden(d.candidateFailure) ? loadFailureCopy(d.candidateFailure, '重複の候補').title : '重複の候補を読み込めませんでした'}
                  onRetry={() => void (d.data ? d.loadCandidates() : d.load())}
                />
              </td>
            </tr>
          ) : d.candidatesLoading && d.candidates.length === 0 ? (
            <tr>
              <td colSpan={6} className={styles.stateCell}>
                <ListState kind="loading" title="重複の候補を読み込んでいます" />
              </td>
            </tr>
          ) : d.candidates.length === 0 ? (
            <tr>
              <td colSpan={6} className={styles.stateCell}>
                <ListState
                  kind="empty"
                  emptyPreset={filtering ? 'filtered' : 'readonly'}
                  title={filtering ? '条件に合う候補はありません' : '重複の候補はありません'}
                  description={
                    filtering
                      ? '「未確認」「保留」「結び付けた」「別人」や検索を外すと、すべて出ます'
                      : '同じ人が別の友だちとして登録されていそうなときに、ここに出ます。'
                  }
                  action={
                    filtering ? (
                      <Button type="button" variant="secondary" onClick={d.clearFilters}>
                        条件を外す
                      </Button>
                    ) : (
                      <Button type="button" variant="secondary" onClick={() => void d.loadCandidates()}>
                        もう一度見直す
                      </Button>
                    )
                  }
                />
              </td>
            </tr>
          ) : d.candidates.map((candidate) => {
            const href = `/friends/identity-candidates?id=${encodeURIComponent(candidate.id)}`
            const evidenceText = candidate.evidenceSummary.length ? candidate.evidenceSummary.join('・') : '根拠を確認'
            const accountsText = [candidate.left.lineAccountName, candidate.right.lineAccountName]
              .filter(Boolean)
              .join(' ／ ') || emptyValue('unknown')
            return (
              <Tr key={candidate.id} data-row-id={candidate.id}>
                <Td>
                  <span className={styles.pairCell}>
                    <Avatar name={candidate.left.label} size={24} />
                    <Link href={href} className={styles.pairLink} title={candidate.left.label}>
                      {candidate.left.label}
                    </Link>
                    <span aria-hidden="true" className={styles.pairSep}>↔</span>
                    <Avatar name={candidate.right.label} size={24} />
                    <Link href={href} className={styles.pairLink} title={candidate.right.label}>
                      {candidate.right.label}
                    </Link>
                  </span>
                </Td>
                <Td>
                  <StatusBadge
                    dot={false}
                    size="compact"
                    tone={
                      candidate.confidence.label === 'very_high' || candidate.confidence.label === 'high'
                        ? 'success'
                        : candidate.confidence.label === 'low'
                          ? 'warning'
                          : 'neutral'
                    }
                  >
                    {CONFIDENCE_LABEL[candidate.confidence.label] ?? candidate.confidence.label}
                  </StatusBadge>
                </Td>
                <Td>
                  <span className={styles.evidenceRow}>
                    <TruncatedText className={styles.evidenceText} value={evidenceText} />
                    {candidate.confidence.label === 'low' ? (
                      <StatusBadge dot={false} tone="warning" size="compact">根拠不足</StatusBadge>
                    ) : null}
                  </span>
                </Td>
                <Td>
                  <TruncatedText value={accountsText} />
                </Td>
                <DateCell>{formatDateTime(candidate.reviewedAt ?? candidate.detectedAt)}</DateCell>
                <Td>
                  <TextLink inline href={href}>
                    根拠を確認 →
                  </TextLink>
                </Td>
              </Tr>
            )
          })}
        </tbody>
      </DataTable>

      {d.candidateTotal > CANDIDATE_PAGE_SIZE ? (
        <ListPagePagination>
          <span className={styles.countText}>
            {`${formatNumber(d.candidateTotal)}組中 ${formatNumber(rangeStart)}〜${formatNumber(rangeEnd)}組`}
          </span>
          <Pagination
            page={d.page}
            pageCount={candidatePageCount}
            onPageChange={d.setPage}
            disabled={d.candidatesLoading}
            ariaLabel="重複候補のページ"
          />
        </ListPagePagination>
      ) : null}

      {d.data ? (
        <ListPageSection inset="parent" aria-labelledby="dup-accounts-title">
          <div className={styles.panelHead}>
            <h3 id="dup-accounts-title" className={styles.panelTitle}>アカウントごとの重なり</h3>
            <p className={styles.panelSub}>どのアカウントに重複が偏っているか</p>
          </div>
          {d.data.perAccount.length === 0 ? (
            <p className={styles.panelSub}>アカウントが登録されていません。</p>
          ) : (
            <DataTable>
              <colgroup>
                <col />
                <col className={styles.colNum} />
                <col className={styles.colNum} />
                <col className={styles.colNumLast} />
              </colgroup>
              <thead>
                <TableHeadRow>
                  <Th>アカウント</Th>
                  <Th align="right">友だち</Th>
                  <Th align="right">うち重複</Th>
                  <Th align="right">重複の割合</Th>
                </TableHeadRow>
              </thead>
              <tbody>
                {d.data.perAccount.map((row) => (
                  <Tr key={row.accountId}>
                    <Td><TruncatedText className={styles.accountName} value={row.accountName} /></Td>
                    <Td align="right">{formatNumber(row.friends)}</Td>
                    <Td align="right">{formatNumber(row.dups)}</Td>
                    <Td align="right"><span className={styles.rateValue}>{`${(row.dupRate * 100).toFixed(0)}%`}</span></Td>
                  </Tr>
                ))}
              </tbody>
            </DataTable>
          )}
        </ListPageSection>
      ) : null}

      {d.data && d.data.perAccount.length >= 2 && d.data.pairwiseOverlap ? (
        <ListPageSection inset="parent" aria-labelledby="dup-matrix-title">
          <div className={styles.panelHead}>
            <h3 id="dup-matrix-title" className={styles.panelTitle}>アカウント間 重複マトリクス</h3>
            <p className={styles.panelSub}>同じ人が両方にいる数</p>
          </div>
          <DataTable>
            <thead>
              <TableHeadRow>
                <Th>行 ＼ 列</Th>
                {d.data.perAccount.map((col) => (
                  <Th key={col.accountId} align="right" title={col.accountName}>
                    {col.accountName}
                  </Th>
                ))}
              </TableHeadRow>
            </thead>
            <tbody>
              {d.data.perAccount.map((row) => (
                <Tr key={row.accountId}>
                  <Td><TruncatedText className={styles.accountName} value={row.accountName} /></Td>
                  {d.data!.perAccount.map((col) => {
                    if (row.accountId === col.accountId) {
                      return <Td key={col.accountId} align="right"><EmptyCell /></Td>
                    }
                    const pair = d.data!.pairwiseOverlap!.find(
                      (p) => p.fromAccountId === row.accountId && p.toAccountId === col.accountId,
                    )
                    return <Td key={col.accountId} align="right">{formatNumber(pair?.overlap ?? 0)}</Td>
                  })}
                </Tr>
              ))}
            </tbody>
          </DataTable>
        </ListPageSection>
      ) : null}
    </ListPage>
  )
}
