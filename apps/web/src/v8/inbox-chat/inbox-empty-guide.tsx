'use client'
import { Mail } from 'lucide-react'
import { InstagramMark } from '@/components/shared/brand-marks'
import Button from '@/components/shared/button';
import ListState from '@/components/shared/list-state';
import { INBOX_EMAIL_LOAD_MORE_LABEL, INBOX_LOAD_MORE_LABEL } from '@/components/shared/inbox-list';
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
  const href = isInstagram ? '/settings/sns#instagram' : '/settings/sns'
  return (
    <ListState
      kind="empty"
      emptyPreset="readonly"
      icon={isInstagram ? <InstagramMark size={20} /> : <Mail aria-hidden="true" size={20} />}
      title={isInstagram
        ? 'Instagram をつなぐと、DM をここで読んで返せます'
        : 'メールを設定すると、店の問い合わせメールをここで読めます'}
      description={isInstagram
        ? '設定の SNS 連携から Instagram アカウントを接続すると、この受信箱で DM を確認・返信できます。'
        : '設定の「連携」のメールで転送を設定して受信確認を済ませると、この受信箱で店のメールを読めます。店のメールは受信専用です。'}
      action={(
        <Button
          variant="primary"
          type="button"
          disabled={staffRole === null}
          lockedReason={lockedReason}
          onClick={() => onOpenSettings(href)}
        >
          {isInstagram ? 'Instagram を設定する' : 'メールを設定する'}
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
export default function InboxEmptyGuide({ unread: unreadCount, overdue: overdueCount, slaEnabled, chats, emails, hasMoreChats = false, hasMoreEmails = false, onOpenTarget }: {
  /** 未対応の件数。読めなかった時は null（0件と見せない）。 */
  unread: number | null
  /** 期限超過（SLA無しは1時間以上待ち）の件数。読めなかった時は null。 */
  overdue: number | null
  slaEnabled: boolean
  chats: Pick<ChatListItem, 'id' | 'status' | 'lastMessageAt'>[]
  emails: Pick<EmailInboxItem, 'threadId' | 'isUnread' | 'lastMessageAt' | 'lastIncomingAt'>[]
  /** 左の一覧にまだ読み込んでいない LINE 会話があるか（ボタン名「さらに読み込む」）。 */
  hasMoreChats?: boolean
  /** 左の一覧にまだ読み込んでいないメールがあるか（ボタン名「メールの続きを読み込む」）。 */
  hasMoreEmails?: boolean
  onOpenTarget: (target: OldestAttentionTarget) => void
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
    // 件数は上の札とまったく同じ出どころ。期限なしの一覧で未読込の続きがある時だけ、
    // 読み込み済み一覧から古い未返信を開く範囲と、実際の追加読み込みボタン名を案内する。
    const target = oldestAttentionTarget(chats, emails)
    const moreActionLabel = [
      hasMoreChats ? `「${INBOX_LOAD_MORE_LABEL}」` : null,
      hasMoreEmails ? `「${INBOX_EMAIL_LOAD_MORE_LABEL}」` : null,
    ].filter((label): label is string => label !== null).join('や')
    const scopeNote = !slaEnabled && moreActionLabel
      ? target
        ? `読み込み済みの会話の中でいちばん古い未返信を開きます。さらに古い未返信は左の一覧で${moreActionLabel}から確認できます。`
        : `読み込み済みの会話に未返信がありません。左の一覧で${moreActionLabel}を押して確認してください。`
      : null
    const summary = parts.join('・')
    return (
      <ListState
        kind="empty"
        emptyPreset="readonly"
        title="対応が必要な会話があります"
        description={scopeNote ? (summary ? `${summary}。${scopeNote}` : scopeNote) : summary}
        action={target ? (
          <Button variant="primary" type="button" onClick={() => onOpenTarget(target)}>
            いちばん古い会話を開く
          </Button>
        ) : undefined}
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
