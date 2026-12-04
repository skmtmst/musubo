'use client'
import { InstagramMark } from '@/components/shared/brand-marks'
import Button from '@/components/shared/button';
import ListState from '@/components/shared/list-state';
import { INBOX_EMAIL_LOAD_MORE_LABEL, INBOX_LOAD_MORE_LABEL } from '@/components/shared/inbox-list';
import { PERMISSION_LOCK_REASON, permissionLockReason } from '@/components/shared/permission-lock';
import { type ChatListItem } from '@/lib/api';
import { formatNumber } from '@/lib/format';
import { canViewHqMail } from '@/lib/hq-mail-access';
import { readPermissionSessionSnapshot, SESSION_SNAPSHOT_CHANGED } from '@/lib/session-snapshot';
import { canManageRole, useStaffIdentity, useStaffRole } from '@/lib/staff-role';
import { useSyncExternalStore } from 'react';
import { oldestAttentionTarget, type EmailInboxItem, type OldestAttentionTarget } from './inbox-model';

/**
 * 未設定の受信経路（Instagram）を選んだときの中央案内。
 * 通常の未選択案内と同じ ListState の型で表示し、設定画面へ誘導する。
 * 権限が足りない人にはボタンを隠さず、共通の押せない表示と理由の吹き出しを付ける。
 */
export function InboxChannelSetupGuide({
  channel,
  staffRole,
  onOpenSettings,
}: {
  channel: 'instagram'
  staffRole: string | null
  onOpenSettings: (href: string) => void
}) {
  return (
    <ListState
      kind="empty"
      emptyPreset="readonly"
      icon={<InstagramMark size={20} />}
      title="Instagram をつなぐと、DM をここで読んで返せます"
      description="設定の SNS 連携から Instagram アカウントを接続すると、この受信箱で DM を確認・返信できます。"
      action={<InboxChannelSettingsButton channel={channel} staffRole={staffRole} onOpenSettings={onOpenSettings} />}
    />
  )
}

const subscribeSession = (listener: () => void) => {
  window.addEventListener(SESSION_SNAPSHOT_CHANGED, listener)
  return () => window.removeEventListener(SESSION_SNAPSHOT_CHANGED, listener)
}

const readsImpersonation = () => readPermissionSessionSnapshot()?.impersonation?.mode === 'read'

/**
 * 受信経路（Instagram）の設定を開くボタン。管理できない人と閲覧の代理ログイン中には押せない形と理由の吹き出しを出す。
 */
export function InboxChannelSettingsButton({
  channel: _channel,
  staffRole,
  onOpenSettings,
}: {
  channel: 'instagram'
  staffRole: string | null
  onOpenSettings: (href: string) => void
}) {
  const readingImpersonation = useSyncExternalStore(subscribeSession, readsImpersonation, () => false)
  const canManage = canManageRole(staffRole) && !readingImpersonation
  const lockedReason = readingImpersonation
    ? PERMISSION_LOCK_REASON.impersonation
    : staffRole !== null ? permissionLockReason(staffRole, canManage, 'manager') : undefined
  return (
    <Button
      variant="primary"
      type="button"
      disabled={staffRole === null}
      lockedReason={lockedReason}
      onClick={() => onOpenSettings('/settings/sns#instagram')}
    >
      Instagram を設定する
    </Button>
  )
}

/**
 * 店を選んだ受信箱のメールタブから、統括専用の共有メール画面（/hq/mail）へ案内するボタン。
 * 統括の閲覧権限がない人には隠さず灰色と理由の吹き出しで表示し、押しても移動しない。
 */
export function HqMailEntryButton() {
  const identity = useStaffIdentity()
  const staffRole = useStaffRole()
  if (staffRole === null) {
    return (
      <Button variant="primary" type="button" disabled>
        統括の共有メールを開く
      </Button>
    )
  }
  const lockedReason = canViewHqMail(identity) ? undefined : PERMISSION_LOCK_REASON.hqMail
  return (
    <Button variant="primary" href="/hq/mail" lockedReason={lockedReason}>
      統括の共有メールを開く
    </Button>
  )
}

/*
 * 会話を選んでいない時の中央（ID27「次にやること」）。
 * 「会話を選ぶと、ここに表示されます」の1行で空にせず、今の状況と
 * すぐ押せる行き先を出す。件数はサーバーで数えた物だけ（読めない数は
 * 出さない）。全部片づいた時は片づいたと言う。
 */
export default function InboxEmptyGuide({ unread, overdue, slaEnabled, chats, emails, hasMoreChats = false, hasMoreEmails = false, onOpenTarget }: {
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
