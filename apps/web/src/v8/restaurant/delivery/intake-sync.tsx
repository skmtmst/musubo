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
import { formatTime } from '@/lib/format'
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

/** 配達サービスにそろえたい向き。確認中でサーバーが向きを返している時はその向きを使い、無い時は状態と期限から決める。 */
export function intakeDirection(state: DeliveryServiceState, nowMs: number): IntakeAction {
  if (state.sync === 'sending' && (state.syncDirection === 'stop' || state.syncDirection === 'resume')) return state.syncDirection
  return state.intakeStatus === 'stopped' && !isStopExpired(state, nowMs) ? 'stop' : 'resume'
}

/** サービスの札の下に出す短い1行。 */
export function IntakeSyncLine({ state, nowMs, showConfirmed }: { state: DeliveryServiceState; nowMs: number; showConfirmed: boolean }) {
  /*
   * 期限の過ぎた停止への自動の再開が断られ、次に送るまで待っている間は、送ったとは言わず次の時刻を出す。
   * 次の送り直しが2時間の上限を過ぎる時は、上限でやめることを出す。サーバーが待ちの時だけ返すので、端末の時計では判断しない。
   */
  const retryAt = state.sync === 'sending' && state.autoRetryAt ? formatTime(state.autoRetryAt, '') : ''
  if (retryAt) return <span className={styles.syncLine} title={`配達サービスが混み合っているため、${retryAt}に受付の再開を送り直します`}>{`${retryAt}に再開を送り直します`}</span>
  const giveUpAt = state.sync === 'sending' && state.autoGiveUpAt ? formatTime(state.autoGiveUpAt, '') : ''
  if (giveUpAt) return <span className={styles.syncLine} title={`配達サービスが混み合っているため、停止の期限から2時間の${giveUpAt}で自動の再開をやめます`}>{`${giveUpAt}で自動の再開をやめます`}</span>
  if (state.sync === 'sending') return <span className={styles.syncLine}>{`${WORDS[intakeDirection(state, nowMs)].sent}。確認中です`}</span>
  if (state.sync === 'needs_check') return <span className={styles.syncLine} data-sync="needs-check">配達サービスの画面で要確認</span>
  if (state.sync === 'confirmed' && showConfirmed) return <span className={styles.syncLine}>確認済み</span>
  return null
}

/**
 * 人が確かめる必要のあるサービスの案内。何が起きたかはサーバーの文（checkMessage）を出し、押せる人にだけ次に押す物を添える。
 * 停止の時間が過ぎた後は、確かめた記録だけではそろわずサーバーも断るので、［確かめました］を出さずに［再開］へ案内する。
 * ただし再開をこの画面から送れないサービス（open_on_service）は、そのサービスの画面で開けてから［確かめました］を押す。
 * 届いた操作を記録できていない時（unrecorded）は、確かめただけでは直らないので、もう一度［止める］か［再開］を押してもらう。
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
  const unsupported = state.service === 'ubereats' || state.checkReason === 'open_on_service'
  const openOnService = unsupported && (state.checkReason === 'open_on_service' || isStopExpired(state, nowMs))
  const redo = state.checkReason === 'unrecorded' && !unsupported
  /* ［再開］で直す時（期限が過ぎ、この画面から再開を送れる）。 */
  const expired = isStopExpired(state, nowMs) && !unsupported
  const direction = intakeDirection(state, nowMs)
  const words = WORDS[direction]
  const message = state.checkMessage?.trim().replace(/。$/, '')
  const sentences = message ? `${label}：${message}。`.split(/(?<=。)/) : [`${label}へ${words.sent}。${label}の画面でも、${words.asking}確かめてください。`]
  /* 違っていた時の直し方は、理由が今そろえたい向きと合う時だけ書く（逆の向きへ直させないため）。 */
  const opposite: DeliveryIntakeCheckReason = direction === 'stop' ? 'resume_unconfirmed' : 'stop_unconfirmed'
  /* 押せないと分かった人（閲覧のみ・権限なし・閲覧の代理ログイン）には、押す物を案内せず、押せる人へ知らせてもらう。役割の確認中は何も足さない。 */
  if (!canManage) {
    if (lockedReason) sentences.push('この権限では操作できません。権限のある人に知らせてください。')
  } else if (redo) sentences.push('確かめたら、もう一度［止める］か［再開］を押してください。')
  else if (openOnService) sentences.push(`${label}の画面で受付を開けたら、［確かめました］を押してください。`)
  else if (!expired) sentences.push(state.checkReason === opposite ? '確かめたら［確かめました］を押してください。' : `${words.otherwise}${label}の画面で${words.fix}から［確かめました］を押してください。`)
  else {
    if (!message?.includes('［再開］')) sentences.push(`確かめたら、${label}の［再開］を押してください。`)
    /* ［再開］は確かめる窓なしで送るので、押すと何が起きるかを先に書く。 */
    sentences.push(`［再開］を押すと、${label}で注文を受け始めます。`)
  }
  return (
    <Notice
      tone="warn"
      density="compact"
      action={expired || redo ? undefined : (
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

/** 返事のそろい具合に、あとで読んだ一覧のそろい具合を重ねる（あとで読んだ方が新しい）。 */
export function latestSync(sync: SyncMap | undefined, latest: DeliveryServiceState[] | null): SyncMap {
  const merged: SyncMap = { ...sync }
  for (const state of latest ?? []) if (state.sync) merged[state.service] = state.sync
  return merged
}

/** 停止・再開を送った後の知らせ。届いたと分かった分と、確認中・要確認の分を混ぜない。 */
export function intakeResultNotice({ direction, applied, failed, unsure = [], sync }: {
  direction: IntakeAction
  applied: DeliveryService[]
  failed: DeliveryService[]
  /** 送る途中で記録に失敗し、届いたか分からないサービス。 */
  unsure?: DeliveryService[]
  sync: SyncMap
}): { notice: DeliveryNoticeState; awaiting: DeliveryService[] } {
  const awaiting = applied.filter((service) => sync[service] === 'sending')
  const unclear = applied.filter((service) => sync[service] === 'needs_check')
  const done = applied.filter((service) => !awaiting.includes(service) && !unclear.includes(service))
  const names = (services: DeliveryService[]) => services.map(labelOf).join('・')
  const word = direction === 'stop' ? '停止' : '再開'
  const text = [
    done.length > 0 ? `${names(done)}の受付を${word}しました。` : '',
    awaiting.length > 0 ? `${names(awaiting)}へ${WORDS[direction].sent}。確認中です。` : '',
    unclear.length > 0 ? `${names(unclear)}へ${WORDS[direction].sent}。届いたか分からないため、配達サービスの画面でも確かめてください。` : '',
    unsure.length > 0 ? `${names(unsure)}は、${word}を送った結果を記録できませんでした。配達サービスの画面で受付の状態を確かめてください。` : '',
    failed.length > 0 ? `${names(failed)}の受付は${word}できませんでした。もう一度お試しください。` : '',
  ].join('')
  return {
    notice: { tone: failed.length > 0 || unclear.length > 0 || unsure.length > 0 ? 'warn' : awaiting.length > 0 ? 'info' : 'success', text },
    awaiting,
  }
}

/**
 * 自動の再開を送っている間に押した時（409）の知らせ。押したサービスのうち送れた分はふだんの文で伝え、
 * 自動の再開を送っているサービスには何も送っていないことと、次にすることを書く。
 * もう一度読んだ一覧（latest）で自動の再開がもう受付中にそろっていたら、送っているところとは言わず、そろったことを書く。
 */
export function intakeAutoSendingNotice({ direction, applied = [], autoSending, failed, unsure = [], sync, latest = null }: {
  direction: IntakeAction
  applied?: DeliveryService[]
  autoSending: DeliveryService[]
  failed: DeliveryService[]
  unsure?: DeliveryService[]
  sync: SyncMap
  latest?: DeliveryServiceState[] | null
}): DeliveryNoticeState {
  const merged = latestSync(sync, latest)
  const sentNotice = applied.length > 0 || failed.length > 0 || unsure.length > 0 ? intakeResultNotice({ direction, applied, failed, unsure, sync: merged }).notice : null
  const sent = sentNotice?.text ?? ''
  const opened = autoSending.filter((service) => latest?.some((state) => state.service === service && state.intakeStatus === 'open' && state.sync === 'confirmed'))
  const checkNeeded = autoSending.filter((service) => !opened.includes(service) && latest?.some((state) => state.service === service && state.sync === 'needs_check'))
  const still = autoSending.filter((service) => !opened.includes(service) && !checkNeeded.includes(service))
  const list = (services: DeliveryService[]) => services.map(labelOf).join('・')
  const done = opened.length === 0 ? '' : direction === 'stop'
    ? `${list(opened)}はいま注文を受けています（停止の時間が過ぎたため自動で受付を再開しました）。止める時は、もう一度［止める］を押してください。`
    : `${list(opened)}は、停止の時間が過ぎたので自動で受付を再開しました。`
  const check = checkNeeded.length === 0 ? '' : `${list(checkNeeded)}は、自動の再開の結果を配達サービスの画面で確かめる必要があります。下の案内をご覧ください。`
  const names = list(still) || (opened.length === 0 && checkNeeded.length === 0 ? '配達サービス' : '')
  const next = !names ? '' : direction === 'stop'
    ? `${names}は、停止の時間が過ぎたので自動で受付の再開を送っているところです。まだ止めていません。少し待ってから、もう一度［止める］を押してください。`
    : `${names}は、停止の時間が過ぎたので自動で受付の再開を送っているところです。もう一度押さなくても、少し待つと結果が出ます。`
  const warn = direction === 'stop' || still.length > 0 || checkNeeded.length > 0 || (sentNotice !== null && sentNotice.tone !== 'success')
  return { tone: warn ? 'warn' : 'success', text: `${sent}${done}${check}${next}` }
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
