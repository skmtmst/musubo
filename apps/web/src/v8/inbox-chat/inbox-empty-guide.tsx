'use client'
import { Mail } from 'lucide-react'
import { InstagramMark } from '@/components/shared/brand-marks'
import Button from '@/components/shared/button';
import ListState from '@/components/shared/list-state';
import { permissionLockReason } from '@/components/shared/permission-lock';
import { type ChatListItem } from '@/lib/api';
import { formatNumber } from '@/lib/format';
import { canManageRole } from '@/lib/staff-role';
import { oldestAttentionTarget, type EmailInboxItem, type OldestAttentionTarget } from './inbox-model';

/**
 * 未設定の受信経路（Instagram・メール）を選んだときの中央案内。
 * 通常の未選択案内と同じ ListState の型で表示し、設定画面へ誘導する。
 * 権限が足りない人にはボタンを隠さず、共通の押せない表示と理由の吹き出しを付ける。
 */
export function InboxChannelSetupGuide({
  channel,
  staffRole,
  onOpenSettings,
}: {
  channel: 'instagram' | 'email'
  staffRole: string | null
  onOpenSettings: (href: string) => void
}) {
  const canManage = canManageRole(staffRole)
  const lockedReason = staffRole !== null ? permissionLockReason(staffRole, canManage, 'manager') : undefined
  const isInstagram = channel === 'instagram'
  const href = isInstagram ? '/settings/sns#instagram' : '/settings/connections?open=mail'
  return (
    <ListState
      kind="empty"
      emptyPreset="readonly"
      icon={isInstagram ? <InstagramMark size={20} /> : <Mail aria-hidden="true" size={20} />}
      title={isInstagram
        ? 'Instagram をつなぐと、DM をここで読んで返せます'
        : 'メールをつなぐと、お店に届くメールをここで読んで返せます'}
      description={isInstagram
        ? '設定の SNS 連携から Instagram アカウントを接続すると、この受信箱で DM を確認・返信できます。'
        : 'お使いのメールのアドレスとパスワードを入れてつなぎます。'}
      action={(
        <Button
          variant="primary"
          type="button"
          disabled={staffRole === null}
          lockedReason={lockedReason}
          onClick={() => onOpenSettings(href)}
        >
          {isInstagram ? 'Instagram を設定する' : 'メールをつなぐ'}
        </Button>
      )}
    />
  )
}

/*
 * 会話を選んでいない時の中央（ID27「次にやること」）。
 * 「会話を選ぶと、ここに表示されます」の1行で空にせず、今の状況と
 * すぐ押せる行き先を出す。件数はサーバーで数えた物だけ（読めない数は
 * 出さない）。全部片づいた時は片づいたと言う。
 */
export default function InboxEmptyGuide({ unread: unreadCount, overdue: overdueCount, slaEnabled, chats, emails, onOpenTarget, onOpenOldestUnanswered, openingOldest = false }: {
  /** 未対応の件数。読めなかった時は null（0件と見せない）。 */
  unread: number | null
  /** 期限超過（SLA無しは1時間以上待ち）の件数。読めなかった時は null。 */
  overdue: number | null
  slaEnabled: boolean
  chats: Pick<ChatListItem, 'id' | 'status' | 'lastMessageAt'>[]
  emails: Pick<EmailInboxItem, 'threadId' | 'isUnread' | 'lastMessageAt' | 'lastIncomingAt'>[]
  hasMoreChats?: boolean
  hasMoreEmails?: boolean
  onOpenTarget: (target: OldestAttentionTarget) => void
  /** 期限なしの受信箱で、サーバーから最も古い未返信1件を取得して開く。 */
  onOpenOldestUnanswered?: () => void
  openingOldest?: boolean
}) {
  // 一覧に会話がない間は件数を案内せず、未選択時の共通表示にする。
  const hasVisibleRows = chats.length > 0 || emails.length > 0
  const unread = hasVisibleRows ? unreadCount : null
  const overdue = hasVisibleRows ? overdueCount : null
  const parts: string[] = []
  if (unread !== null) parts.push(`未対応 ${formatNumber(unread)} 件`)
  if (overdue !== null) parts.push(`${slaEnabled ? '期限超過' : '1時間以上待ち'} ${formatNumber(overdue)} 件`)
  const need = (unread ?? 0) + (overdue ?? 0)
  const unknown = unread === null || overdue === null
  if (need > 0) {
    const useServerOldest = !slaEnabled && Boolean(onOpenOldestUnanswered)
    const target = useServerOldest ? null : oldestAttentionTarget(chats, emails)
    const summary = parts.join('・')
    const action = useServerOldest ? (
      <Button variant="primary" type="button" busy={openingOldest} busyLabel="開いています…" onClick={() => onOpenOldestUnanswered?.()}>
        いちばん古い会話を開く
      </Button>
    ) : target ? (
      <Button variant="primary" type="button" onClick={() => onOpenTarget(target)}>
        いちばん古い会話を開く
      </Button>
    ) : undefined
    return (
      <ListState
        kind="empty"
        emptyPreset="readonly"
        title="対応が必要な会話があります"
        description={summary}
        action={action}
      />
    )
  }
  if (!unknown) {
    return (
      <ListState kind="empty" emptyPreset="readonly" title="対応が必要な会話はありません" description="左の一覧から選んでください。" />
    )
  }
  // 0件と読めた数があっても、片方が読めない時は断定しない（集計は別々に返る）。
  return (
    <ListState kind="empty" emptyPreset="readonly" title="会話を選ぶと、ここに表示されます" description="左の一覧から選んでください。「要返信」で、まだ返していない会話だけに絞れます。" />
  )
}
