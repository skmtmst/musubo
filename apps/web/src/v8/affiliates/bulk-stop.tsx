'use client'

import type { ReferralMark } from './referral-marks'
import { Pause } from 'lucide-react'
import { describeRateLimited, isApiErrorInstance, retryAfterSecondsOf } from '@/components/shared/api-error-message'
import { bulkFailureReason } from '@/components/shared/bulk-run-dialog'
import Button from '@/components/shared/button'
import ConfirmDialog from '@/components/shared/confirm-dialog'
import { DetailContent, DetailFields, DetailSection } from '@/components/shared/detail-content'
import OperationTargetSummary from '@/components/shared/operation-target-summary'
import { formatNumber } from '@/lib/format'
import type { AffiliateListRow } from './display'

export const BULK_STOP_REQUEST_TIMEOUT_MS = 15_000

export type BulkStopTarget = { id: string; name: string; code?: string }
export type BulkStopFailure = { id: string; name: string; reason: string }
export type BulkStopOutcome = {
  accountId: string | null
  doneCount: number
  alreadyStopped: BulkStopTarget[]
  failures: BulkStopFailure[]
  unknown: BulkStopTarget[]
  notSent: BulkStopTarget[]
}

export type BulkStopSession = {
  sessionId: number
  accountId: string | null
  accountName: string | null
  scopeGeneration: number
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

export function formatBulkFailureSummary(
  failures: readonly BulkStopFailure[],
  alreadyStopped: readonly BulkStopTarget[] = [],
): string {
  const details = failures
    .slice(0, NAME_PREVIEW_LIMIT)
    .map((item) => `${item.name}（${item.reason}）`)
    .join('、')
  const rest = failures.length - NAME_PREVIEW_LIMIT
  const suffix = rest > 0 ? ` ほか ${formatNumber(rest)} 人` : ''
  const alreadyPart =
    alreadyStopped.length > 0 ? `（ほか ${formatNumber(alreadyStopped.length)} 人はすでに止まっていました）` : ''
  return `紹介を止められなかった人がいます（${formatNumber(failures.length)} 人）${alreadyPart}：${details}${suffix}`
}

export function formatBulkStoppedSummary(outcome: BulkStopOutcome): string {
  const alreadyPart =
    outcome.alreadyStopped.length > 0 ? `／すでに止まっていた ${formatNumber(outcome.alreadyStopped.length)} 人` : ''
  const parts = [
    `途中で紹介のまとめ停止を止めました（済み ${formatNumber(outcome.doneCount)} 人${alreadyPart}／止められなかった ${formatNumber(outcome.failures.length)} 人／止まったか確認できない ${formatNumber(outcome.unknown.length)} 人／していない ${formatNumber(outcome.notSent.length)} 人）。`,
  ]
  if (outcome.unknown.length > 0) {
    parts.push(`止まったか確認できない紹介者：${formatBulkTargetsWithCode(outcome.unknown)}。`)
  }
  if (outcome.failures.length > 0) {
    const failedDetails = outcome.failures
      .slice(0, NAME_PREVIEW_LIMIT)
      .map((item) => `${item.name}（${item.reason}）`)
      .join('、')
    const rest = outcome.failures.length - NAME_PREVIEW_LIMIT
    parts.push(`止められなかった紹介者：${failedDetails}${rest > 0 ? ` ほか ${formatNumber(rest)} 人` : ''}。`)
  }
  if (outcome.notSent.length > 0) {
    parts.push(`していない紹介者：${formatBulkPeopleNames(outcome.notSent)}。`)
  }
  parts.push('一覧を読み直して今の状態を確かめてください。')
  return parts.join('')
}

export function formatBulkInterruptedToast(params: {
  accountName: string | null
  sameAccount: boolean
  doneCount: number
  alreadyStoppedCount: number
  failures: readonly BulkStopFailure[]
  unknown: readonly BulkStopTarget[]
  notSentCount: number
}): string {
  const lead = params.accountName
    ? `「${params.accountName}」でのまとめて停止を途中で止めました`
    : 'まとめて停止を途中で止めました'
  const alreadyPart =
    params.alreadyStoppedCount > 0 ? `／すでに止まっていた ${formatNumber(params.alreadyStoppedCount)} 人` : ''
  const parts = [
    `${lead}（済み ${formatNumber(params.doneCount)} 人${alreadyPart}／止められなかった ${formatNumber(params.failures.length)} 人／止まったか確認できない ${formatNumber(params.unknown.length)} 人／していない ${formatNumber(params.notSentCount)} 人）。`,
  ]
  if (params.failures.length > 0) {
    const failedDetails = params.failures
      .slice(0, NAME_PREVIEW_LIMIT)
      .map((item) => `${item.name}（${item.reason}）`)
      .join('、')
    const rest = params.failures.length - NAME_PREVIEW_LIMIT
    parts.push(`止められなかった紹介者：${failedDetails}${rest > 0 ? ` ほか ${formatNumber(rest)} 人` : ''}。`)
  }
  if (params.unknown.length > 0) {
    parts.push(`止まったか確認できない紹介者：${formatBulkTargetsWithCode(params.unknown)}。`)
  }
  parts.push(params.sameAccount ? '一覧を読み直します。' : '元のアカウントに戻って今の状態を確かめてください。')
  return parts.join('')
}

export function bulkStopFailureReason(cause: unknown): string {
  if (isApiErrorInstance(cause)) {
    if (cause.code === 'PENDING_CONVERSIONS_EXIST') {
      const count = (cause.data as { pendingConversions?: unknown } | null | undefined)?.pendingConversions
      return typeof count === 'number' && count > 0
        ? `承認待ちの成果が ${formatNumber(count)} 件あるため止めていません`
        : '承認待ちの成果があるため止めていません'
    }
    if (cause.code === 'AFFILIATE_ALREADY_ARCHIVED') {
      return 'すでにアーカイブされています'
    }
    if (cause.status === 404) return '一覧にありません（削除または別アカウント）'
    if (cause.status === 429) return describeRateLimited(retryAfterSecondsOf(cause))
    if (cause.status === 400 || cause.status === 422) {
      return bulkFailureReason(cause, '入力や状態が合わないため受け付けられませんでした')
    }
  }
  return bulkFailureReason(cause, '止められなかった理由が分かりません（一覧を読み直して状態を確かめてください）')
}

export function isRetryableBulkStopFailure(cause: unknown): boolean {
  if (!isApiErrorInstance(cause)) return true
  if (cause.status === 404) return false
  if (
    cause.code === 'PENDING_CONVERSIONS_EXIST' || cause.code === 'AFFILIATE_ALREADY_ARCHIVED'
  ) {
    return false
  }
  return true
}

export function hasAffiliatePendingConversions(
  row: Pick<AffiliateListRow, 'id' | 'pendingConversions'>,
  pendingAffiliateIds: ReadonlySet<string>,
): boolean {
  return (typeof row.pendingConversions === 'number' && row.pendingConversions > 0) || pendingAffiliateIds.has(row.id)
}

export const WAITING_STOP_REASON = '前の送信の返事を待っています。返事が来るまで選べません'
export const UNCONFIRMED_STOP_REASON = '前の操作の結果を確認できていないため、行の「…」から今の状態を確かめてください'

/** 印がある人を選べない理由。まだ返事が来ていないのか、来ないと分かったのかを分ける。 */
export function unconfirmedStopReason(mark: Pick<ReferralMark, 'unknownAt'> | undefined): string | null {
  if (!mark) return null
  return mark.unknownAt === null ? WAITING_STOP_REASON : UNCONFIRMED_STOP_REASON
}

export function bulkStopUnavailableReason(
  row: AffiliateListRow,
  approvalState: 'loading' | 'ready' | 'error',
  approvalTruncated: boolean,
  pendingAffiliateIds: ReadonlySet<string>,
  unconfirmedReason: string | null = null,
): string | null {
  if (!row.isActive) return 'すでに停止中です'
  if (unconfirmedReason) return unconfirmedReason
  if (hasAffiliatePendingConversions(row, pendingAffiliateIds)) {
    return '承認待ちの成果があるため、行の「…」から個別に確認して止めてください'
  }
  if (approvalState === 'loading') return '承認待ちの成果を確認しています'
  if (approvalState !== 'ready' || approvalTruncated) {
    return '承認待ちの成果を確認できないため、行の「…」から個別に確認して止めてください'
  }
  return null
}

export function AffiliateBulkStopDialog({
  session,
  currentAccountId,
  currentScopeGeneration,
  readonly,
  rolePending,
  busy,
  error,
  failures,
  alreadyStopped,
  unknown,
  notSent,
  retryableIds,
  retryableCount,
  acknowledgedIds,
  onStopRemaining,
  onConfirm,
  onSuccess,
  onCancel,
}: {
  session: BulkStopSession | null
  currentAccountId: string | null
  currentScopeGeneration: number
  readonly: boolean
  rolePending: boolean
  busy: boolean
  error: string
  failures: readonly BulkStopFailure[]
  alreadyStopped: readonly BulkStopTarget[]
  unknown: readonly BulkStopTarget[]
  notSent: readonly BulkStopTarget[]
  retryableIds: ReadonlySet<string>
  retryableCount: number
  acknowledgedIds: ReadonlySet<string>
  onStopRemaining?: () => void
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
  const scopeChanged =
    session.scopeGeneration !== currentScopeGeneration ||
    session.accountId !== currentAccountId ||
    readonly ||
    rolePending
  const noRemainingAction =
    session.started && (hasStopped || (failures.length > 0 && retryableCount === 0))
  const cannotRun = scopeChanged || hasStopped || shownTargets.length === 0 || (failures.length > 0 && retryableCount === 0)
  const disabledReason = scopeChanged
    ? '一覧の条件やアカウントが変わりました。閉じて選び直してください。'
    : unknown.length > 0
      ? '止まったか確認できない紹介者がいるため、閉じて一覧を読み直し、今の状態を確かめてください。'
      : notSent.length > 0
        ? '途中で処理を止めたため、閉じて一覧を読み直し、今の状態を確かめてください。'
        : '止められる対象がありません。閉じて一覧を確かめてください。'
  const titleCount = shownTargets.length

  return (
    <ConfirmDialog
      key={session.sessionId}
      open
      title={titleCount > 0 ? `${formatNumber(titleCount)} 人の紹介をまとめて止めますか？` : '紹介をまとめて止めますか？'}
      description="停止中は紹介リンクを開いても停止の案内が出てクリックや新しい成果は付かず、これまでの成果・報酬・支払いの記録は残ります。止めている間は、すでに紹介した友だちの購入も成果になりません。あとから再開できますが、再開しても止めていた間の分はさかのぼって付きません。承認待ちの成果がある人は、行の「…」から個別に中身を確認して止めてください（このまとめ操作の対象からは外しています）。"
      confirmLabel="まとめて止める"
      confirmIcon={<Pause size={16} aria-hidden="true" />}
      destructive
      busy={busy}
      confirmDisabled={cannotRun}
      confirmDisabledReason={!noRemainingAction && cannotRun ? disabledReason : undefined}
      footerLead={
        busy && onStopRemaining ? (
          <Button type="button" variant="text" size="inline" onClick={onStopRemaining}>
            残りを止める
          </Button>
        ) : undefined
      }
      error={error || undefined}
      onSuccess={onSuccess}
      onConfirm={noRemainingAction ? undefined : () => (cannotRun ? undefined : onConfirm())}
      onCancel={onCancel}
    >
      <OperationTargetSummary
        accounts={[{ id: session.accountId ?? '' }]}
        externalTarget={
          shownTargets.length > 0
            ? {
                label: `止める対象（${formatNumber(shownTargets.length)} 人）`,
                name: formatBulkPeopleNames(shownTargets),
              }
            : undefined
        }
      />
      {shownTargets.length > NAME_PREVIEW_LIMIT ? (
        <DetailContent>
          <DetailSection title="対象の名前（全員）">
            <p className="text-callout" title={shownTargets.map((item) => item.name).join('、')}>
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
          <DetailSection title={`止まったか確認できない紹介者（${formatNumber(unknown.length)} 人）`}>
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
      {alreadyStopped.length > 0 ? (
        <DetailContent>
          <DetailSection title={`すでに止まっていた紹介者（${formatNumber(alreadyStopped.length)} 人）`}>
            <DetailFields>
              <div>
                <dt>{`停止済み（${formatNumber(alreadyStopped.length)} 人）`}</dt>
                <dd title={alreadyStopped.map((item) => item.name).join('、')}>
                  {formatBulkPeopleNames(alreadyStopped)}
                </dd>
              </div>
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
