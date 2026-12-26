'use client'

import { MailCheck } from 'lucide-react'
import Button from '@/components/shared/button'
import Card, { CardHeader } from '@/components/shared/card'
import CopyTextButton from '@/components/shared/copy-text-button'
import StatusBadge, { type StatusBadgeTone } from '@/components/shared/status-badge'
import TruncatedText from '@/components/shared/truncated-text'
import styles from './inventory.module.css'

/*
 * 「予約経路の連携」の「予約サイトの確認」欄。
 *
 * 予約サイトの通知先に取り込みアドレスを足すと、その確認メール（暗証番号・確認リンク）が届く。
 * ぐるなびは暗証番号を店が管理画面に入れる。Retty・食べログは店がログインしてリンクを開く。
 * ホットペッパーはログイン不要なので musubo が自動で確認する。
 * 1通目の予約メールが届くと接続済みになる。接続済みでない行が無くなったら欄ごと出さない。
 */

export type MediaVerification = {
  id: string
  method: 'pin' | 'link' | 'auto_link'
  status: 'waiting' | 'checking' | 'connected' | 'expired' | 'auto_failed'
  pin: string | null
  url: string | null
  /** Gmail の転送を申請したアドレス（一休をつなぐ窓だけで使う）。 */
  requester?: string | null
  receivedAt: string
  expiresAt: string | null
  startedAt: string | null
  connectedAt: string | null
}

export type VerificationRow = { channelId: string; name: string; verification: MediaVerification }

export function verificationState(item: MediaVerification): { tone: StatusBadgeTone; label: string } {
  if (item.status === 'connected') return { tone: 'success', label: '接続済み' }
  if (item.status === 'expired') return { tone: 'danger', label: '期限切れ' }
  if (item.status === 'checking' || (item.status === 'waiting' && item.method === 'auto_link')) return { tone: 'info', label: '確認中' }
  return { tone: 'warning', label: '確認待ち' }
}

function hint(row: VerificationRow): string {
  const { name, verification: item } = row
  if (item.status === 'connected') return item.method === 'auto_link' ? '自動で確認しました' : '接続済みです'
  if (item.status === 'expired') return `${name}の管理画面で通知先を登録し直す`
  if (item.status === 'auto_failed') return '自動で確認できませんでした'
  if (item.method === 'auto_link') return 'musubo が自動で確認しています（ログイン不要）'
  if (item.status === 'checking') return '1通目の予約メールが届くと接続済みになります'
  if (item.method === 'pin') return `${name}の「通知先の設定」に入れて［認証］`
  return `${name}にログインして開く`
}

function clock(iso: string, timezone: string | undefined): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat('ja-JP', { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: timezone || 'Asia/Tokyo' }).format(date)
}

function meta(item: MediaVerification, now: number, timezone: string | undefined): string {
  if (item.status === 'connected') return item.connectedAt ? clock(item.connectedAt, timezone) : ''
  if (item.expiresAt && item.status !== 'expired' && (item.url || item.pin)) {
    const hours = Math.ceil((Date.parse(item.expiresAt) - now) / 3_600_000)
    if (hours > 0) return `あと ${hours} 時間`
  }
  return `${clock(item.receivedAt, timezone)} 着`
}

export default function MediaVerificationCard({ rows, canEdit, lockedReason, timezone, onStart }: {
  rows: VerificationRow[]
  canEdit: boolean
  lockedReason?: string
  timezone?: string
  /** ［コピー］［確認ページを開く］を押したら「確認中」の印を付ける。 */
  onStart: (verificationId: string) => void
}) {
  const open = rows.filter((row) => row.verification.status !== 'connected')
  if (open.length === 0) return null
  const now = Date.now()
  return (
    <Card layout="vertical" padding="default" gap="tight" surface="standard" className={styles.card} aria-labelledby="rs-verify-title">
      <CardHeader
        size="stacked"
        titleId="rs-verify-title"
        title={<span className={styles.verifyTitle}><MailCheck size={16} aria-hidden="true" />予約サイトの確認</span>}
        meta={<StatusBadge tone="warning">{`${open.length} 件`}</StatusBadge>}
      />
      <ul className={styles.verifyList}>
        {rows.map((row) => {
          const item = row.verification
          const state = verificationState(item)
          const showPin = canEdit && item.method === 'pin' && item.pin && item.status !== 'connected' && item.status !== 'expired'
          const showLink = canEdit && item.url && (item.method === 'link' || item.status === 'auto_failed') && item.status !== 'connected' && item.status !== 'expired'
          return (
            <li key={row.channelId} className={styles.verifyRow} data-row-id={row.channelId}>
              <span className={styles.verifyName}><TruncatedText value={row.name} /></span>
              <span className={styles.verifyState}><StatusBadge tone={state.tone}>{state.label}</StatusBadge></span>
              <span className={styles.verifyAction}>
                {!canEdit && (item.method !== 'auto_link' || item.status === 'auto_failed') && item.status !== 'connected' && item.status !== 'expired' ? (
                  <Button disabled lockedReason={lockedReason}>{item.method === 'pin' ? '暗証番号をコピー' : '確認ページを開く'}</Button>
                ) : null}
                {showPin ? (
                  <>
                    <span className={styles.verifyPin} aria-label={`${row.name}の暗証番号 ${item.pin}`}>
                      {item.pin!.split('').map((digit, index) => <span key={index} className={styles.verifyDigit} aria-hidden="true">{digit}</span>)}
                    </span>
                    <CopyTextButton
                      variant="secondary"
                      aria-label={`${row.name}の暗証番号をコピー`}
                      getValue={async () => { onStart(item.id); return item.pin ?? '' }}
                    />
                  </>
                ) : null}
                {showLink ? (
                  <Button
                    href={item.url!}
                    external
                    variant={item.status === 'checking' ? 'secondary' : 'primary'}
                    onClick={() => onStart(item.id)}
                  >
                    確認ページを開く
                  </Button>
                ) : null}
                <span className={styles.verifyHint}><TruncatedText value={hint(row)} /></span>
              </span>
              <span className={styles.verifyMeta}>{meta(item, now, timezone)}</span>
            </li>
          )
        })}
      </ul>
    </Card>
  )
}
