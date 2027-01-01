import { ArrowRight, type LucideIcon } from 'lucide-react'
import Card from './card'
import styles from './go-card.module.css'

/** 押すと次の設定へ進むカード。題・ひとこと・進む矢印。移る前に確かめる時は onPress で窓を開く。 */
export default function GoCard({ title, note, Icon, onPress }: { title: string; note: string; Icon: LucideIcon; onPress: () => void }) {
  return (
    <button type="button" className={styles.card} data-pressable-card onClick={onPress}>
      <Card surface="muted" padding="compact" layout="vertical" gap="tight">
        <span className={styles.iconRow}><Icon className={styles.icon} aria-hidden="true" /><ArrowRight data-link-indicator size={16} aria-hidden="true" /></span>
        <span className={styles.title}>{title}</span>
        <span className={styles.note}>{note}</span>
      </Card>
    </button>
  )
}
