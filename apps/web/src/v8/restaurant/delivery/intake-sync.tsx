'use client'

/*
 * 受付の停止・再開が、配達サービスの側にも届いているかの表示。
 *
 * サーバーは3つで返す。confirmed＝そろっている／sending＝送ったが、まだそろったと分かっていない／
 * needs_check＝届いたか分からない操作が残り、人が配達サービスの画面で確かめる必要がある。
 * どれでもない（古いサーバー）時は何も出さない。
 */

import Button from '@/components/shared/button'
import Notice from '@/components/shared/notice'
import { usePermissionLockReason } from '@/components/shared/use-permission-lock-reason'
import { knownValue } from '@/lib/known-value'
import {
  DELIVERY_SERVICE_LABELS,
  type DeliveryIntakeCheckReason,
  type DeliveryIntakeSync,
  type DeliveryService,
  type DeliveryServiceState,
} from '@/lib/restaurant-delivery-api'
import { formatNumber, formatTime } from '@/lib/format'
import type { DeliveryNoticeState } from './bulk-accept'
import type { IntakeAction } from './intake-access'
import styles from './delivery.module.css'

type SyncMap = Partial<Record<DeliveryService, DeliveryIntakeSync>>

const WORDS: Record<IntakeAction, { sent: string; asking: string; otherwise: string; fix: string; confirmed: string }> = {
  stop: { sent: '停止を送りました', asking: '受付が止まっているか', otherwise: '止まっていない時は、', fix: '止めて', confirmed: '受付の停止を確認しました。' },
  resume: { sent: '再開を送りました', asking: '受付が始まっているか', otherwise: '始まっていない時は、', fix: '始めて', confirmed: '受付の再開を確認しました。' },
}

function labelOf(service: DeliveryService): string {
  return knownValue(DELIVERY_SERVICE_LABELS, service, '配達サービス')
}

/** 停止の時間が過ぎたのに、まだ停止中のままか。 */
function isStopExpired(state: DeliveryServiceState, nowMs: number): boolean {
  const until = state.intakeStatus === 'stopped' && state.stopUntil ? Date.parse(state.stopUntil) : Number.NaN
  return Number.isFinite(until) && until <= nowMs
}

/** 配達サービスにそろえたい向き。停止の時間が過ぎていれば、サーバーは再開を送っている。 */
export function intakeDirection(state: DeliveryServiceState, nowMs: number): IntakeAction {
  return state.intakeStatus === 'stopped' && !isStopExpired(state, nowMs) ? 'stop' : 'resume'
}

/** サービスの札の下に出す短い1行。 */
export function IntakeSyncLine({ state, nowMs, showConfirmed }: { state: DeliveryServiceState; nowMs: number; showConfirmed: boolean }) {
  /* 期限の過ぎた停止への自動の再開が断られ、次に送るまで待っている間は、送ったとは言わず次の時刻を出す。 */
  const retryAt = state.sync === 'sending' && isStopExpired(state, nowMs) && state.autoRetryAt ? formatTime(state.autoRetryAt, '') : ''
  if (retryAt) return <span className={styles.syncLine} title={`配達サービスが混み合っているため、${retryAt}に受付の再開を送り直します`}>{`${retryAt}に再開を送り直します`}</span>
  if (state.sync === 'sending') return <span className={styles.syncLine}>{`${WORDS[intakeDirection(state, nowMs)].sent}。確認中です`}</span>
  if (state.sync === 'needs_check') return <span className={styles.syncLine} data-sync="needs-check">配達サービスの画面で要確認</span>
  if (state.sync === 'confirmed' && showConfirmed) return <span className={styles.syncLine}>確認済み</span>
  return null
}

/**
 * 人が確かめる必要のあるサービスの案内。何が起きたかはサーバーの文（checkMessage）を出し、次に押す物を添える。
 * 停止の時間が過ぎた後は、確かめた記録だけではそろわずサーバーも断るので、［確かめました］を出さずに［再開］へ案内する。
 */
export function IntakeCheckNotice({ state, nowMs, canManage, disabledReason, checking, onCheck }: {
  state: DeliveryServiceState
  nowMs: number
  canManage: boolean
  disabledReason?: string
  /** 記録している途中のサービス。同じ店では1つずつ記録する。 */
  checking: DeliveryService | null
  onCheck: (service: DeliveryService) => void
}) {
  const lockedReason = usePermissionLockReason(canManage)
  const label = state.label || labelOf(state.service)
  const expired = isStopExpired(state, nowMs)
  const direction = intakeDirection(state, nowMs)
  const words = WORDS[direction]
  const message = state.checkMessage?.trim().replace(/。$/, '')
  const sentences = message ? `${label}：${message}。`.split(/(?<=。)/) : [`${label}へ${words.sent}。${label}の画面でも、${words.asking}確かめてください。`]
  /* 違っていた時の直し方は、理由が今そろえたい向きと合う時だけ書く（逆の向きへ直させないため）。 */
  const opposite: DeliveryIntakeCheckReason = direction === 'stop' ? 'resume_unconfirmed' : 'stop_unconfirmed'
  /* 押せないと分かった人（閲覧のみ・権限なし・閲覧の代理ログイン）には、押せる人へ頼んでもらう。役割の確認中は何も足さない。 */
  if (!canManage) {
    if (lockedReason) sentences.push(expired ? `［再開］はこの権限では押せません。権限のある人に、${label}の［再開］を頼んでください。` : `［確かめました］はこの権限では押せません。確かめたら、権限のある人に押してもらってください。`)
  } else if (!expired) sentences.push(state.checkReason === opposite ? '確かめたら［確かめました］を押してください。' : `${words.otherwise}${label}の画面で${words.fix}から［確かめました］を押してください。`)
  else {
    if (!message?.includes('［再開］')) sentences.push(`確かめたら、${label}の［再開］を押してください。`)
    /* ［再開］は確かめる窓なしで送るので、押すと何が起きるかを先に書く。 */
    sentences.push(`［再開］を押すと、${label}で注文を受け始めます。`)
  }
  return (
    <Notice
      tone="warn"
      density="compact"
      action={expired ? undefined : (
        <Button
          size="compact"
          aria-label={`${label}の受付を確かめました`}
          lockedReason={lockedReason}
          disabled={!canManage || Boolean(disabledReason) || checking !== null}
          disabledReason={disabledReason}
          busy={checking === state.service}
          busyLabel="記録中…"
          widthReserve="idle"
          onClick={() => onCheck(state.service)}
        >
          確かめました
        </Button>
      )}
    >
      {/* 狭い幅でもサービス名の途中で折れないよう、文ごとに行を分ける。 */}
      {sentences.map((sentence) => <span key={sentence} className={styles.checkSentence}>{sentence}</span>)}
    </Notice>
  )
}

/** 停止・再開を送った後の知らせ。届いたと分かった分と、確認中・要確認の分を混ぜない。 */
export function intakeResultNotice({ direction, applied, failed, sync }: {
  direction: IntakeAction
  applied: DeliveryService[]
  failed: DeliveryService[]
  sync: SyncMap
}): { notice: DeliveryNoticeState; awaiting: DeliveryService[] } {
  const awaiting = applied.filter((service) => sync[service] === 'sending')
  const unclear = applied.filter((service) => sync[service] === 'needs_check')
  const done = applied.filter((service) => !awaiting.includes(service) && !unclear.includes(service))
  const names = (services: DeliveryService[]) => services.map(labelOf).join('・')
  const word = direction === 'stop' ? '停止' : '再開'
  const text = [
    done.length > 0 ? (direction === 'stop' ? `${formatNumber(done.length)}件のサービスの受付を停止しました。` : `${names(done)}の受付を再開しました。`) : '',
    awaiting.length > 0 ? `${names(awaiting)}へ${WORDS[direction].sent}。確認中です。` : '',
    unclear.length > 0 ? `${names(unclear)}へ${WORDS[direction].sent}。届いたか分からないため、配達サービスの画面でも確かめてください。` : '',
    failed.length > 0 ? `${names(failed)}の受付は${word}できませんでした。もう一度お試しください。` : '',
  ].join('')
  return {
    notice: { tone: failed.length > 0 || unclear.length > 0 ? 'warn' : awaiting.length > 0 ? 'info' : 'success', text },
    awaiting,
  }
}

/**
 * 自動の再開を送っている間に押した時（409）の知らせ。押したサービスのうち送れた分はふだんの文で伝え、
 * 自動の再開を送っているサービスには何も送っていないことと、次にすることを書く。
 */
export function intakeAutoSendingNotice({ direction, applied, autoSending, failed, sync }: {
  direction: IntakeAction
  applied: DeliveryService[]
  autoSending: DeliveryService[]
  failed: DeliveryService[]
  sync: SyncMap
}): DeliveryNoticeState {
  const sent = applied.length > 0 || failed.length > 0 ? intakeResultNotice({ direction, applied, failed, sync }).notice.text : ''
  const names = autoSending.map(labelOf).join('・') || '配達サービス'
  const next = direction === 'stop'
    ? `${names}は、停止の時間が過ぎたので自動で受付の再開を送っているところです。まだ止めていません。少し待ってから、もう一度［停止］を押してください。`
    : `${names}は、停止の時間が過ぎたので自動で受付の再開を送っているところです。もう一度押さなくても、少し待つと結果が出ます。`
  return { tone: 'warn', text: `${sent}${next}` }
}

/** 確認中だったサービスがそろった時の知らせ。 */
export function intakeSettledNotice(direction: IntakeAction, services: DeliveryService[]): DeliveryNoticeState {
  return { tone: 'success', text: `${services.map(labelOf).join('・')}の${WORDS[direction].confirmed}` }
}

const SYNC_WORDS: Record<DeliveryIntakeSync, string> = { confirmed: '', sending: '（確認中）', needs_check: '（要確認）' }

/** 先に状態が変わっていた（409）時の知らせ。一覧から読んだ今の状態をそのまま伝える。 */
export function intakeConflictNotice(services: DeliveryService[], latest: DeliveryServiceState[] | null): DeliveryNoticeState {
  const now = (latest ?? []).filter((state) => services.includes(state.service))
    .map((state) => `${state.label || labelOf(state.service)}は${state.intakeStatus === 'stopped' ? '停止中' : '受付中'}${state.sync ? SYNC_WORDS[state.sync] ?? '' : ''}`)
  return {
    tone: 'warn',
    text: now.length > 0
      ? `受付の状態が、押す前に見ていた時から変わっていました。いま、${now.join('、')}です。必要な時は、もう一度操作してください。`
      : '受付の状態が、押す前に見ていた時から変わっていました。今の状態を読み込めなかったので、画面を読み直して確かめてください。',
  }
}
