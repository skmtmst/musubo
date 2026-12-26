import type { ReactNode } from 'react'
import Link from 'next/link'
import { ChevronRight } from 'lucide-react'
import Card, { CardHeader } from '@/components/shared/card'
import StatusBadge, { type StatusBadgeTone } from '@/components/shared/status-badge'
import styles from './connections.module.css'

export interface ConnectionRow {
  key: string
  name: string
  /** つなぐと何ができるか。1行。 */
  note: string
  mark: ReactNode
  href: string
  state: { label: string; tone: StatusBadgeTone }
}
export interface ConnectionGroup { title: string; rows: ConnectionRow[] }

/** つなげる物の一覧。行を押すと、その連携の画面へ進む。 */
export default function ConnectionList({ groups }: { groups: ConnectionGroup[] }) {
  return groups.map((group) => (
    <Card key={group.title} appearance="outlined" layout="vertical" padding="default" gap="normal">
      <CardHeader title={group.title} />
      <ul className={styles.rows}>
        {group.rows.map((row) => (
          <li key={row.key}>
            <Link prefetch={false} href={row.href} className={styles.row}>
              <span className={styles.mark}>{row.mark}</span>
              <span className={styles.words}>
                <span className={styles.name}>{row.name}</span>
                <span className={styles.note}>{row.note}</span>
              </span>
              <span className={styles.state}><StatusBadge tone={row.state.tone}>{row.state.label}</StatusBadge></span>
              <ChevronRight size={16} aria-hidden="true" className={styles.go} />
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  ))
}
