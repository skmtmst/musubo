import styles from './unread-count-badge.module.css'

/** 数が分からない時は、数を推測せず、中に何も置かない赤い丸だけを出す。 */
export default function UnreadCountBadge({ count, id, className }: { count?: number; id?: string; className?: string }) {
  if (count !== undefined && count <= 0) return null
  const label = count === undefined ? '未読' : `未読 ${count}件`
  return <span id={id} className={[count === undefined ? styles.dot : styles.badge, className].filter(Boolean).join(' ')} role={count === undefined ? 'img' : undefined} aria-label={label} title={label}>
    {count === undefined ? null : count >= 99 ? '99+' : count}
  </span>
}
