import type { ButtonHTMLAttributes, ReactNode } from 'react'
import Button from './button'
import type { HTMLAttributes } from 'react'
import styles from './inbox-list.module.css'
import Avatar from './avatar'
import UnreadCountBadge from './unread-count-badge'
import { formatListRecent, formatListRecentTitle } from '@/lib/format'
import { Star } from 'lucide-react'

type PartProps = HTMLAttributes<HTMLDivElement>
/** 受信箱の一覧の続きを読むボタンの名前。一覧と案内の文で同じ言葉を使う。 */
export const INBOX_LOAD_MORE_LABEL = 'さらに読み込む'
export const INBOX_EMAIL_LOAD_MORE_LABEL = 'メールの続きを読み込む'
/** 絞り込みの動きは画面が渡し、受信箱の列の並びはここが持つ。 */
export function InboxListHeader(props: HTMLAttributes<HTMLElement>) { return <section {...props} className={styles.header} /> }
export function InboxListHeadline({ title, help, children, ...props }: Omit<PartProps, 'title'> & { title?: ReactNode; help?: ReactNode }) {
  return <div {...props} className={styles.headline}>
    {title ? <div className={styles.headlineTitle}>{title}{help}</div> : null}
    {children}
  </div>
}
export function InboxListSearch(props: PartProps) { return <div {...props} className={styles.search} /> }
export function InboxFilterControls(props: PartProps) { return <div {...props} className={styles.filters} /> }
/** 絞り込みの行で内容幅を保つ補助操作の置き場。 */
export function InboxFilterSlot(props: PartProps) { return <div {...props} className={styles.contentSlot} /> }
/** 並びの置き場。既定と違う並びのときは小さな印を付ける。 */
export function InboxSortSlot({ changed, ...props }: PartProps & { changed: boolean }) { return <div {...props} data-inbox-sort-changed={changed || undefined} className={styles.sortSlot} /> }

/** LINEとメールで同じ名前の表示。未読は名前だけを強くし、全文はtitleに残す。 */
export function InboxListName({ name, unread, id }: { name: string; unread: boolean; id?: string }) {
  return <p id={id} data-inbox-name data-unread={unread || undefined} className={`text-ink text-sm ${styles.name}`} title={name}>{name}</p>
}

/** 友だちと共通の注目印。行を開く操作の内側なので、ここは表示だけにする。 */
export function InboxListAttention({ on, id }: { on?: boolean; id?: string }) {
  return on ? <Star id={id} size={16} role="img" aria-label="注目" className={styles.attention}><title>注目</title></Star> : null
}

/** 会話・メール・古い本文の取得は画面が持ち、続きを読む操作の形は共通で持つ。 */
export function InboxHistoryButton({ context, busy, onClick, children }: { context: 'list' | 'thread'; busy: boolean; onClick: () => void; children: ReactNode }) {
  return <Button variant="text" type="button" busy={busy} busyLabel="読み込み中…" disabled={busy} onClick={onClick} className={context === 'list' ? styles.loadMore : styles.olderMessages}>{children}</Button>
}

/** 会話を開いている印は、マウスを乗せた印とは分ける。 */
export function InboxListRow({ selected, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { selected: boolean }) {
  return <button {...props} type="button" aria-current={selected ? 'true' : undefined} className={[styles.row, props.className].filter(Boolean).join(' ')} />
}

/** 3経路で共用する会話の行。余白と区切りは受信箱の持ち主に集約する。 */
export function InboxChannelRow({ name, pictureUrl, preview, at, now, unread, unreadCount, badge, status, selected, onClick }: {
  name: string; pictureUrl?: string | null; preview: string; at: string; now?: number; unread: boolean
  /** 自分がまだ読んでいない受信の数。口が数を返さない経路は渡さず、赤い丸だけを出す。 */
  unreadCount?: number
  /** 時刻の下に出す対応状況の札。 */
  status?: ReactNode
  badge: ReactNode; selected: boolean; onClick: () => void
}) {
  return <div className={styles.channelDivider}><InboxListRow selected={selected} onClick={onClick} aria-label={name} aria-description={`${unread ? unreadCount ? `未読 ${unreadCount}件。` : '未読。' : ''}${preview}`}>
    <div className={styles.channelRow}>
      <span className={styles.channelAvatar}><Avatar name={name} src={pictureUrl} size={34} />{unread ? <UnreadCountBadge count={unreadCount || undefined} className={styles.channelUnread} /> : null}</span>
      <div className={styles.channelContent}><InboxListName name={name} unread={unread} /><span className={styles.channelPreview} title={preview}>{preview}</span>{badge}</div>
      <span className={styles.channelAside}><time dateTime={at} title={formatListRecentTitle(at, { now }) || undefined}>{formatListRecent(at, { now })}</time>{status}</span>
    </div>
  </InboxListRow></div>
}
export function InboxChannelRows({ children }: { children: ReactNode }) { return <div className={styles.channelRows}>{children}</div> }
