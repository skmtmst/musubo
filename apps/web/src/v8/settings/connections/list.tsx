import { Check, ChevronRight, Mail } from 'lucide-react'
import Button from '@/components/shared/button'
import Card, { CardHeader } from '@/components/shared/card'
import type { ConnectionGenre, ConnectionService } from './catalog'
import { PREPARING_WORD } from '@/components/shared/preparing-dialog'
import { Skeleton } from '@/components/shared/skeleton'
import StatusBadge from '@/components/shared/status-badge'
import styles from './connections.module.css'

/** on=つながっている、started=途中、paused=解除している、off=まだ、preparing=これから使えるようになる、unknown=読めなかった、loading=読み込み中。 */
export type ConnectionState = 'on' | 'started' | 'paused' | 'off' | 'preparing' | 'unknown' | 'loading'

const GENERIC = { mail: Mail } as const

function ServiceIcon({ service }: { service: ConnectionService }) {
  if (service.icon) return <img className={styles.icon} src={`/service-icons/${service.icon}.webp`} alt="" width={40} height={40} loading="lazy" />
  const Icon = GENERIC[service.generic ?? 'mail']
  return <span className={styles.icon} aria-hidden="true"><Icon size={20} /></span>
}

function Words({ service }: { service: ConnectionService }) {
  return (
    <span className={styles.words}>
      <span className={styles.name}>{service.name}</span>
      <span className={styles.note}>{service.note}</span>
    </span>
  )
}

const LABEL = { started: 'つづける', paused: 'つなぎ直す', off: '連携', unknown: 'もう一度読み込む' } as const

interface RowActions {
  onOpen: (site: string) => void
  onReload: () => void
  /** つなげない人への理由。つなげる人には無い。 */
  lockedReason?: string
}

function Row({ service, state, onOpen, onReload, lockedReason }: { service: ConnectionService; state: ConnectionState } & RowActions) {
  const { site, href = '', name } = service
  const connected = { size: 'inline', variant: 'text', textTone: 'accent', 'aria-label': `${name}：連携中` } as const
  const label = <><Check size={16} aria-hidden="true" />連携中<ChevronRight size={16} aria-hidden="true" /></>
  const action = state === 'loading' ? <Skeleton width={64} height={32} />
    : state === 'preparing' ? <StatusBadge tone="neutral">{PREPARING_WORD}</StatusBadge>
    : state === 'unknown' ? <Button size="compact" aria-label={`${name}：${LABEL.unknown}`} onClick={onReload}>{LABEL.unknown}</Button>
      : state === 'on' ? site ? <Button {...connected} onClick={() => onOpen(site)}>{label}</Button> : <Button {...connected} href={href}>{label}</Button>
        : site ? <Button size="compact" aria-label={`${name}：${LABEL[state]}`} lockedReason={lockedReason} onClick={() => onOpen(site)}>{LABEL[state]}</Button>
          : <Button size="compact" aria-label={`${name}：${LABEL[state]}`} href={href}>{LABEL[state]}</Button>
  return <div className={styles.row} aria-busy={state === 'loading' || undefined}><ServiceIcon service={service} /><Words service={service} />{action}</div>
}

/** つなげるサービスを、ジャンルごとに1つずつ並べる。 */
export default function ConnectionList({ genres, states, ...actions }: { genres: ConnectionGenre[]; states: Record<string, ConnectionState> } & RowActions) {
  return genres.map((genre) => (
    <Card key={genre.title} appearance="outlined" layout="vertical" padding="default" gap="normal">
      <CardHeader title={genre.title} />
      <ul className={styles.rows}>
        {genre.services.map((service) => (
          <li key={service.key} className={styles.item}><Row service={service} state={states[service.key] ?? 'loading'} {...actions} /></li>
        ))}
      </ul>
    </Card>
  ))
}
