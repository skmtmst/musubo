'use client'

import { Pause } from 'lucide-react'
import ConfirmDialog from '@/components/shared/confirm-dialog'
import { DetailContent, DetailFields, DetailSection } from '@/components/shared/detail-content'
import OperationTargetSummary from '@/components/shared/operation-target-summary'
import { formatNumber } from '@/lib/format'
import type { AffiliateListRow } from './display'

export type BulkStopTarget = { id: string; name: string; code?: string }
export type BulkStopFailure = { id: string; name: string; reason: string }
export type BulkStopOutcome = {
  doneCount: number
  failures: BulkStopFailure[]
  unknown: BulkStopTarget[]
  notSent: BulkStopTarget[]
}

export type BulkStopSession = {
  accountId: string | null
  scopeKey: string
  targets: BulkStopTarget[]
  excludedPending: BulkStopTarget[]
  started: boolean
}

const NAME_PREVIEW_LIMIT = 5

export function formatBulkTargetWithCode(person: BulkStopTarget): string {
  const code = typeof person.code === 'string' ? person.code.trim() : ''
  return code ? `${person.name}（${code}）` : person.name
}

export function formatBulkTargetsWithCode(people: readonly BulkStopTarget[], limit = NAME_PREVIEW_LIMIT): string {
  if (people.length === 0) return 'なし'
  const head = people.slice(0, limit).map(formatBulkTargetWithCode).join('、')
  const rest = people.length - limit
  return rest > 0 ? `${head} ほか ${formatNumber(rest)} 人` : head
}

export function formatBulkPeopleNames(people: readonly BulkStopTarget[], limit = NAME_PREVIEW_LIMIT): string {
  if (people.length === 0) return 'なし'
  const head = people.slice(0, limit).map((person) => person.name).join('、')
  const rest = people.length - limit
  return rest > 0 ? `${head} ほか ${formatNumber(rest)} 人` : head
}

export function formatBulkFailureSummary(failures: readonly BulkStopFailure[]): string {
  const details = failures
    .slice(0, NAME_PREVIEW_LIMIT)
    .map((item) => `${item.name}（${item.reason}）`)
    .join('、')
  const rest = failures.length - NAME_PREVIEW_LIMIT
  const suffix = rest > 0 ? ` ほか ${formatNumber(rest)} 人` : ''
  return `紹介を止められなかった人がいます（${formatNumber(failures.length)} 人）：${details}${suffix}`
}

export function formatBulkStoppedSummary(outcome: BulkStopOutcome): string {
  const parts = [
    `途中で紹介のまとめ停止を止めました（済み ${formatNumber(outcome.doneCount)} 人／失敗 ${formatNumber(outcome.failures.length)} 人／結果を確認できない ${formatNumber(outcome.unknown.length)} 人／していない ${formatNumber(outcome.notSent.length)} 人）。`,
  ]
  if (outcome.unknown.length > 0) {
    parts.push(`結果を確認できない紹介者：${formatBulkTargetsWithCode(outcome.unknown)}。`)
  }
  if (outcome.failures.length > 0) {
    const failedDetails = outcome.failures
      .slice(0, NAME_PREVIEW_LIMIT)
      .map((item) => `${item.name}（${item.reason}）`)
      .join('、')
    const rest = outcome.failures.length - NAME_PREVIEW_LIMIT
    parts.push(`失敗した紹介者：${failedDetails}${rest > 0 ? ` ほか ${formatNumber(rest)} 人` : ''}。`)
  }
  if (outcome.notSent.length > 0) {
    parts.push(`していない紹介者：${formatBulkPeopleNames(outcome.notSent)}。`)
  }
  parts.push('一覧を読み直して今の状態を確かめてください。')
  return parts.join('')
}

export function bulkStopUnavailableReason(
  row: AffiliateListRow,
  approvalState: 'loading' | 'ready' | 'error',
  approvalTruncated: boolean,
  pendingAffiliateIds: ReadonlySet<string>,
): string | null {
  if (!row.isActive) return 'すでに停止中です'
  if (approvalState === 'loading') return '承認待ちの成果を確認しています'
  if (approvalState !== 'ready' || approvalTruncated) {
    return '承認待ちの成果を確認できないため、行の「…」から個別に確認して止めてください'
  }
  if (pendingAffiliateIds.has(row.id)) {
    return '承認待ちの成果があるため、行の「…」から個別に確認して止めてください'
  }
  return null
}

export function AffiliateBulkStopDialog({
  session,
  currentAccountId,
  currentScopeKey,
  readonly,
  rolePending,
  busy,
  error,
  failures,
  unknown,
  notSent,
  retryableIds,
  retryableCount,
  acknowledgedIds,
  onConfirm,
  onSuccess,
  onCancel,
}: {
  session: BulkStopSession | null
  currentAccountId: string | null
  currentScopeKey: string
  readonly: boolean
  rolePending: boolean
  busy: boolean
  error: string
  failures: readonly BulkStopFailure[]
  unknown: readonly BulkStopTarget[]
  notSent: readonly BulkStopTarget[]
  retryableIds: ReadonlySet<string>
  retryableCount: number
  acknowledgedIds: ReadonlySet<string>
  onConfirm: () => Promise<boolean | undefined>
  onSuccess: () => void
  onCancel: () => void
}) {
  if (!session) return null

  const hasStopped = unknown.length > 0 || notSent.length > 0
  const remainingTargets = session.started
    ? session.targets.filter((target) => !acknowledgedIds.has(target.id))
    : session.targets
  const shownTargets =
    hasStopped || (failures.length > 0 && retryableCount === 0)
      ? []
      : failures.length > 0
        ? remainingTargets.filter((target) => retryableIds.has(target.id))
        : remainingTargets
  const scopeChanged = session.accountId !== currentAccountId || session.scopeKey !== currentScopeKey || readonly || rolePending
  const cannotRun = scopeChanged || hasStopped || shownTargets.length === 0 || (failures.length > 0 && retryableCount === 0)
  const disabledReason = scopeChanged
    ? '一覧の条件やアカウントが変わりました。閉じて選び直してください。'
    : unknown.length > 0
      ? '結果を確認できない紹介者がいるため、閉じて一覧を読み直し、今の状態を確かめてください。'
      : notSent.length > 0
        ? '途中で処理を止めたため、閉じて一覧を読み直し、今の状態を確かめてください。'
        : '止められる対象がありません。閉じて一覧を確かめてください。'
  const titleCount = shownTargets.length

  return (
    <ConfirmDialog
      open
      title={titleCount > 0 ? `${formatNumber(titleCount)} 人の紹介をまとめて止めますか？` : '紹介をまとめて止めますか？'}
      description="停止中は紹介リンクを開いても停止の案内が出てクリックや新しい成果は付かず、これまでの成果・報酬・支払いの記録は残ります（あとから再開できます）。承認待ちの成果がある人は、行の「…」から個別に中身を確認して止めてください（このまとめ操作の対象からは外しています）。"
      confirmLabel="まとめて止める"
      confirmIcon={<Pause size={16} aria-hidden="true" />}
      destructive
      busy={busy}
      confirmDisabled={cannotRun}
      confirmDisabledReason={cannotRun ? disabledReason : undefined}
      error={error || undefined}
      onSuccess={onSuccess}
      onConfirm={() => (cannotRun ? undefined : onConfirm())}
      onCancel={onCancel}
    >
      <OperationTargetSummary
        accounts={[{ id: session.accountId ?? '' }]}
        externalTarget={{
          label: `止める対象（${formatNumber(shownTargets.length)} 人）`,
          name: formatBulkPeopleNames(shownTargets),
        }}
      />
      {shownTargets.length > NAME_PREVIEW_LIMIT ? (
        <DetailContent>
          <DetailSection title="対象の名前（全員）">
            <p title={shownTargets.map((item) => item.name).join('、')}>
              {shownTargets.map((item) => item.name).join('、')}
            </p>
          </DetailSection>
        </DetailContent>
      ) : null}
      {!session.started && session.excludedPending.length > 0 ? (
        <DetailContent>
          <DetailSection title="対象から外した紹介者">
            <DetailFields>
              <div>
                <dt>{`承認待ちあり（${formatNumber(session.excludedPending.length)} 人）`}</dt>
                <dd title={session.excludedPending.map((item) => item.name).join('、')}>
                  {formatBulkPeopleNames(session.excludedPending)}
                </dd>
              </div>
            </DetailFields>
          </DetailSection>
        </DetailContent>
      ) : null}
      {unknown.length > 0 ? (
        <DetailContent>
          <DetailSection title={`結果を確認できない紹介者（${formatNumber(unknown.length)} 人）`}>
            <DetailFields>
              {unknown.map((item) => (
                <div key={item.id}>
                  <dt title={formatBulkTargetWithCode(item)}>{formatBulkTargetWithCode(item)}</dt>
                  <dd>通信失敗または時間切れのため、閉じて一覧を読み直し今の状態を確かめてください</dd>
                </div>
              ))}
            </DetailFields>
          </DetailSection>
        </DetailContent>
      ) : null}
      {failures.length > 0 ? (
        <DetailContent>
          <DetailSection title={`止められなかった紹介者（${formatNumber(failures.length)} 人）`}>
            <DetailFields>
              {failures.map((item) => (
                <div key={item.id}>
                  <dt title={item.name}>{item.name}</dt>
                  <dd>{item.reason}</dd>
                </div>
              ))}
            </DetailFields>
          </DetailSection>
        </DetailContent>
      ) : null}
      {notSent.length > 0 ? (
        <DetailContent>
          <DetailSection title={`していない紹介者（${formatNumber(notSent.length)} 人）`}>
            <DetailFields>
              <div>
                <dt>{`未送信（${formatNumber(notSent.length)} 人）`}</dt>
                <dd title={notSent.map((item) => item.name).join('、')}>
                  {formatBulkPeopleNames(notSent)}
                </dd>
              </div>
            </DetailFields>
          </DetailSection>
        </DetailContent>
      ) : null}
    </ConfirmDialog>
  )
}
