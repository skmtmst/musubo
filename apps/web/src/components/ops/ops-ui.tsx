'use client'
import { japaneseDetailOf } from '@/components/shared/api-error-message'

import { describeApiFailure } from '@/components/shared/api-error-message'
import type { ReactNode } from 'react'
import Chip, { type ChipTone } from '@/components/shared/chip'
import { ApiError } from '@/lib/api'
import { isStepUpRequired } from '@/lib/api/transport/errors'
import { formatListDay, formatListTimestamp } from '@/lib/format'

/**
 * 運営コンソール（★管理画面 37）だけで使う小さな部品と表記の決まり。
 *
 * 札は共通の `Chip`、数値カードは共通の `KpiCard`、表は共通の `DataTable`
 * を使う。ここには「状態をどの札で出すか」と「日付・プランの表記」だけを置く。
 */

/*
 * 契約先は「アカウントの利用状態」（status）と「請求の状態」（plan_status）の
 * 2軸で見る。1枚の札にまとめると、請求が解約済みでも一覧は「契約中」になり、
 * 詳細の「契約の状況」と矛盾して件数も画面ごとにずれる（監査 R153）。
 */
export function tenantUseStatusChip(status: string): ReactNode {
  if (status === 'suspended') return <Chip tone="danger">利用停止</Chip>
  if (status === 'archived') return <Chip tone="neutral">解約済み</Chip>
  return <Chip tone="ok">利用中</Chip>
}

export function planStatusChip(planStatus: string): ReactNode {
  const tone: ChipTone =
    planStatus === 'active' ? 'ok'
    : planStatus === 'trialing' ? 'info'
    : planStatus === 'past_due' ? 'danger'
    : 'neutral'
  return <Chip tone={tone}>{PLAN_STATUS_LABEL[planStatus] ?? planStatus}</Chip>
}

export const PLAN_LABEL: Record<string, string> = { light: 'ライト', standard: 'スタンダード', pro: 'プロ' }

export function planLabel(planKey: string | null): string {
  if (!planKey) return '—'
  return PLAN_LABEL[planKey] ?? planKey
}

export const PLAN_STATUS_LABEL: Record<string, string> = {
  exempt: '課金対象外',
  trialing: 'トライアル中',
  active: '契約中',
  past_due: '決済失敗',
  canceled: '請求解約',
}

export const ROLE_LABEL: Record<string, string> = { owner: 'オーナー', admin: '管理者', staff: 'スタッフ' }

/*
 * 運営コンソールの日時はすべて日本時間で出す。端末のタイムゾーンに従うと、
 * スタッフ画面（Asia/Tokyo 固定）や監査ログと同じ記録が別の時刻に見えて
 * 照合を誤る（監査 R160）。
 */
export function formatDateTime(value: string | null | undefined): string {
  if (!value) return '—'
  return formatListTimestamp(value, { fallback: value })
}

export function formatDate(value: string | null | undefined): string {
  if (!value) return '—'
  return formatListDay(value, value)
}

export const AUDIT_ACTION_LABEL: Record<string, { label: string; tone: ChipTone }> = {
  'application.contact': { label: '申込の連絡を記録', tone: 'info' },
  'application.approve': { label: '申込を承認', tone: 'info' },
  'application.invite': { label: '利用開始メールを送信', tone: 'info' },
  'agency.create': { label: '代理店を追加', tone: 'info' },
  'agency.update': { label: '代理店の情報を変更', tone: 'info' },
  'agency.invite': { label: '代理店の招待を送り直し', tone: 'info' },
  'agency.stop': { label: '代理店を停止', tone: 'warn' },
  'agency.resume': { label: '代理店を再開', tone: 'info' },
  'agency.link.renew': { label: '登録リンクを作り直し', tone: 'info' },
  'agency.reward.change': { label: '代理店の報酬を変更', tone: 'warn' },
  'agency.reward_pattern.create': { label: '代理店報酬を作成', tone: 'info' },
  'agency.reward_pattern.update': { label: '代理店報酬を変更', tone: 'warn' },
  'agency.reward_pattern.standard': { label: '標準の代理店報酬を変更', tone: 'warn' },
  'agency.reward_pattern.delete': { label: '代理店報酬を削除', tone: 'danger' },
  'agency.assign': { label: '契約先の代理店を変更', tone: 'warn' },
  'agency.payout.record': { label: '報酬を支払い済みに', tone: 'info' },
  'agency.payout.cancel': { label: '報酬の支払い済みを取り消し', tone: 'warn' },
  'tenant.create': { label: '契約先を作成', tone: 'info' },
  'tenant.status.change': { label: '契約先の状態を変更', tone: 'warn' },
  'tenant.feature_packs.change': { label: '機能パックを変更', tone: 'info' },
  'impersonation.start': { label: '代理ログイン（閲覧）', tone: 'neutral' },
  'impersonation.write': { label: '代理ログイン（書き込み）', tone: 'danger' },
  'impersonation.end': { label: '代理ログインを終了', tone: 'neutral' },
  'pii.reveal': { label: '個人情報を表示', tone: 'danger' },
  'ticket.view': { label: 'チケットを閲覧', tone: 'neutral' },
  'billing.sync': { label: '請求書を決済サービスと同期', tone: 'info' },
  'member.invite': { label: '運営メンバーを追加', tone: 'info' },
  'member.deactivate': { label: '運営メンバーを停止', tone: 'warn' },
  'member.activate': { label: '運営メンバーを再開', tone: 'info' },
  'ticket.create': { label: 'お問い合わせを作成', tone: 'info' },
  'ticket.spam': { label: 'お問い合わせの迷惑の疑いを変更', tone: 'neutral' },
  'ticket.reply': { label: 'お問い合わせに返信', tone: 'info' },
  'ticket.stage.change': { label: 'お問い合わせの段階を変更', tone: 'neutral' },
  'pricing_condition.create': { label: '利用条件を作成', tone: 'info' },
  'pricing_condition.revise': { label: '利用条件を改定', tone: 'warn' },
  'tenant.musubo_pricing.switch': { label: '新料金へ切り替え', tone: 'warn' },
  'individual_quote.create': { label: '個別見積もりを作成', tone: 'info' },
  'individual_quote.update': { label: '個別見積もりを変更', tone: 'info' },
  'individual_quote.send': { label: '個別見積もりを送信', tone: 'info' },
  'individual_quote.resolve_send': { label: '見積もりの送信結果を確定', tone: 'warn' },
}

/**
 * 対応表に無い操作（Worker に新しい操作が増えたのに画面が追いついていない時）。
 * 内部の名前を言葉の代わりに出さず「そのほかの操作」と出す。内部の名前を見せる場所は、吹き出し（title）と CSV だけにする。
 */
export const UNKNOWN_AUDIT_ACTION_LABEL = 'そのほかの操作'

export function auditActionLabel(action: string): string {
  return Object.prototype.hasOwnProperty.call(AUDIT_ACTION_LABEL, action) ? AUDIT_ACTION_LABEL[action]!.label : UNKNOWN_AUDIT_ACTION_LABEL
}

/** 吹き出しの文。対応表に無い操作だけ、運営が調べられるよう内部の名前を添える（一覧と契約先の詳細で同じ）。 */
export function auditActionTitle(action: string, label = auditActionLabel(action)): string {
  return Object.prototype.hasOwnProperty.call(AUDIT_ACTION_LABEL, action) ? label : `${label}（${action}）`
}

export function auditActionChip(action: string): ReactNode {
  const meta = Object.prototype.hasOwnProperty.call(AUDIT_ACTION_LABEL, action) ? AUDIT_ACTION_LABEL[action] : undefined
  if (!meta) return <span title={action}><Chip tone="neutral">{UNKNOWN_AUDIT_ACTION_LABEL}</Chip></span>
  return <Chip tone={meta.tone}>{meta.label}</Chip>
}

/** 契約先詳細へのリンク。静的書き出しのため動的セグメントは使わず `?id=` で渡す。 */
export function tenantDetailHref(id: string): string {
  return `/ops/tenants/detail?id=${encodeURIComponent(id)}`
}

/**
 * `fetchApi` は 2xx 以外を例外（ApiError）にして投げる。運営コンソールの画面は
 * `res.success` で分岐する書き方なので、例外を `{ success: false, error }` に直して返す。
 * これが無いと、API が 4xx/5xx を返したときに busy が戻らず画面が固まる（2026-09-17 の
 * 「AIで下書きを作る」が作成中のまま止まった件）。
 */
/** 5xx は本文の文言が画面へ渡らない（`extractApiErrorMessage`）ので、状態コードから言い換える。 */
export function opsErrorMessage(error: ApiError): string {
  if (japaneseDetailOf(error)) return japaneseDetailOf(error)
  if (isStepUpRequired(error)) return '本人確認が済んでいないので、まだ実行していません。もう一度お試しください'
  if (error.status === 503) return 'この機能はいまの環境では使えません（設定が未完了です）'
  if (error.status === 504) return '処理が時間内に終わりませんでした。手で進めるか、少し待ってからもう一度お試しください'
  if (error.status === 502) return '外部の処理に失敗しました。少し待ってからもう一度お試しください'
  if (error.status === 403) return 'この操作をする権限がありません'
  if (error.status === 404) return '対象が見つかりません。画面を読み直してください'
  if (error.status >= 500) return 'サーバーでエラーが起きました。少し待ってからもう一度お試しください'
  return '処理に失敗しました。通信を確かめて、もう一度お試しください。'
}

export async function opsCall<T>(call: Promise<T>): Promise<T | { success: false; error: string }> {
  try {
    return await call
  } catch (error) {
    if (error instanceof ApiError) return { success: false, error: opsErrorMessage(error) }
    if (error instanceof TypeError) return { success: false, error: '通信できませんでした。ネットワークを確認してもう一度お試しください' }
    return { success: false, error: describeApiFailure(error, '保存', { scope: 'hq' }) }
  }
}
