import Link from 'next/link'
import { Check, ChevronRight, Mail } from 'lucide-react'
import Button from '@/components/shared/button'
import Card, { CardHeader } from '@/components/shared/card'
import type { ConnectionGenre, ConnectionService } from './catalog'
import styles from './connections.module.css'

/** on=つながっている、started=途中、paused=解除している、off=まだ、unknown=読めなかった、loading=読み込み中。 */
export type ConnectionState = 'on' | 'started' | 'paused' | 'off' | 'unknown' | 'loading'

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
  const { site, href = '' } = service
  if (state === 'on') {
    const body = <><ServiceIcon service={service} /><Words service={service} /><span className={styles.on}><Check size={16} aria-hidden="true" />連携中</span><ChevronRight size={16} aria-hidden="true" className={styles.go} /></>
    return site
      ? <button type="button" className={styles.row} onClick={() => onOpen(site)}>{body}</button>
      : <Link prefetch={false} href={href} className={styles.row}>{body}</Link>
  }
  return (
    <div className={styles.row}>
      <ServiceIcon service={service} />
      <Words service={service} />
      {state === 'loading' ? <span className={styles.loading} role="status" aria-label={`${service.name}：読み込み中`} />
        : state === 'unknown' ? <Button size="compact" aria-label={`${service.name}：${LABEL.unknown}`} onClick={onReload}>{LABEL.unknown}</Button>
          : site ? <Button size="compact" aria-label={`${service.name}：${LABEL[state]}`} lockedReason={lockedReason} onClick={() => onOpen(site)}>{LABEL[state]}</Button>
            : <Button size="compact" aria-label={`${service.name}：${LABEL[state]}`} href={href}>{LABEL[state]}</Button>}
    </div>
  )
}

/** つなげるサービスを、ジャンルごとに1つずつ並べる。 */
export default function ConnectionList({ genres, states, ...actions }: { genres: ConnectionGenre[]; states: Record<string, ConnectionState> } & RowActions) {
  return genres.map((genre) => (
    <Card key={genre.title} appearance="outlined" layout="vertical" padding="default" gap="normal">
      <CardHeader title={genre.title} />
      <ul className={styles.rows}>
        {genre.services.map((service) => (
          <li key={service.key}><Row service={service} state={states[service.key] ?? 'loading'} {...actions} /></li>
        ))}
      </ul>
    </Card>
  ))
}
