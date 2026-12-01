import { CircleCheck } from 'lucide-react'
import { ProgressBar } from '@/components/shared/progress'
import { type FollowerImportState, type LineAccountConnectData } from '@/lib/api'
import Button from '@/components/shared/button'
import Card from '@/components/shared/card'
import Notice from '@/components/shared/notice'
import StatusBadge from '@/components/shared/status-badge'
import { formatNumber } from '@/lib/format'
import type { HandoverProgress } from './check-rows'
import RegistrationNoticeLine from './registration-notice-line'
import styles from './register.module.css'

function elapsedDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}秒`
  if (seconds < 3600) return `${Math.floor(seconds / 60)}分`
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}時間`
  return `${Math.floor(seconds / 86400)}日`
}

interface Props {
  connection: Pick<LineAccountConnectData, 'displayName' | 'basicId' | 'followerImport' | 'remainingActions' | 'verification'>
  accountName: string
  createdId: string
  importRunning: boolean
  importFriends: boolean
  importState: FollowerImportState | null
  handover: HandoverProgress
  idleSeconds: number | null
  requestError: boolean
  onRefresh?: () => void
  refreshing?: boolean
  styleLabel?: string
  showImport?: boolean
  onStart?: () => void
  starting?: boolean
}

export function CompletionHandover({ connection, importRunning, importState, handover,
  idleSeconds, requestError, onRefresh, refreshing, onStart, starting }: Props) {
  const capability = importState?.capability ?? connection.followerImport.capability
  const phase = importState?.phase ?? connection.followerImport.phase
  const complete = phase === 'completed'
  const updateUnknown = importRunning && Boolean(importState?.updatedAt) && idleSeconds === null
  const hasError = Boolean(importState?.lastError) || requestError
  const checking = Boolean(importState?.lastError) || requestError || updateUnknown || (importRunning && idleSeconds !== null && idleSeconds >= 60)
  const review = complete && (handover.needsReview > 0 || (importState?.profileErrors ?? 0) > 0)
  const total = handover.confirmed
  const processed = total === null ? handover.processed : Math.min(handover.processed, total)
  const countsKnown = importState !== null && total !== null
  const count = countsKnown ? total === 0 && complete ? '0 人' : `${formatNumber(processed)} / ${formatNumber(total)} 人` : '人数を確認中'
  const notStarted = !importRunning && phase === 'not_started'
  const canStart = notStarted && capability === 'available' && Boolean(onStart)
  const badge = checking
    ? importRunning ? '止まっています' : '要確認'
    : review ? '要確認'
    : complete && countsKnown ? '完了'
    : importRunning ? '進行中'
    : notStarted && capability === 'available' ? 'していません' : '確認中'

  return <Card as="section" surface="standard" layout="vertical" contentPadding="var(--tpl-htn-note-pad)" gap="var(--tpl-htn-gap-s)" aria-label="友だちの引き継ぎ">
    <div className={styles.connectionSummary}>
      <h3 className={styles.connectionSummaryValue}>友だちの引き継ぎ</h3>
      {!notStarted ? <span role="status">{count}</span> : null}
      <StatusBadge dot={false} tone={checking || review ? 'caution' : complete ? 'success' : 'neutral'}>
        {capability === 'unavailable' && notStarted && !checking ? '利用できません' : badge}
      </StatusBadge>
      {checking && onRefresh && <Button type="button" onClick={onRefresh} busy={refreshing} busyLabel="確認中…">状態を再確認</Button>}
      {canStart && <Button type="button" onClick={onStart} busy={starting} busyLabel="引き継ぎを始めています…">引き継ぐ</Button>}
    </div>
    {(importRunning || complete && countsKnown) && <ProgressBar appearance="quota" tone={checking ? 'warning' : undefined} max={total || 1}
      value={total === 0 && complete ? 1 : processed} indeterminate={total === null} indeterminateVisual="empty" label="友だちの引き継ぎ進捗" />}
    {!hasError && importRunning && idleSeconds !== null && importState?.updatedAt ? <p className={styles.progressNote}>最終更新：{elapsedDuration(idleSeconds)}前</p> : null}
    {checking ? <p className={styles.progressNote} role="status">{updateUnknown ? '最終更新を確認できません' : !hasError && importRunning && idleSeconds !== null && idleSeconds >= 60 ? `${elapsedDuration(idleSeconds)}${idleSeconds < 3600 || idleSeconds >= 86400 ? '間' : ''}、引き継ぎの状態が更新されていません` : '進み具合を確認できません。状態を再確認してください。'}</p> : null}
    {notStarted && handover.foundSoFar > 0 ? <p className={styles.progressNote}>これまでに確認できた友だち {formatNumber(handover.foundSoFar)}人</p> : null}
    {handover.needsReview > 0 ? <Notice tone="warn" compact>{formatNumber(handover.needsReview)}件は取り込めず、確認が必要です。</Notice> : null}
    {(importState?.profileErrors ?? 0) > 0 ? <Notice tone="warn" compact>一部のプロフィールを読み込めませんでした。友だち一覧で確認してください。</Notice> : null}
  </Card>
}

/** 登録結果と、登録後に行う操作。 */
export default function Step5Completion(props: Props) {
  const { connection, accountName, styleLabel, showImport = props.importFriends } = props
  return <div className={styles.receiptPanel + ' ' + styles.connectionStack} data-design-node="nRtpJ">
    <Card as="section" surface="standard" layout="vertical" contentPadding="var(--tpl-htn-panel-pad)" gap="var(--tpl-htn-panel-gap)" aria-label="登録完了">
      <div className={styles.doneHero}>
        <CircleCheck size={40} className={styles.doneIcon} aria-hidden="true" />
        <h2 data-step-heading tabIndex={-1} className={styles.doneTitle}>{(connection.displayName ?? accountName) || 'LINEアカウント'}を登録しました</h2>
        <p className={styles.progressNote}>{[connection.basicId, styleLabel ? `使い方：${styleLabel}` : null].filter(Boolean).join('・')}</p>
      </div>
    </Card>
    {showImport ? <CompletionHandover {...props} /> : null}
    <RegistrationNoticeLine />
  </div>
}
