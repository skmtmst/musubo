import Link from 'next/link'
import { Bot, Check, ChevronRight, Mail, Plug } from 'lucide-react'
import Button from '@/components/shared/button'
import Card, { CardHeader } from '@/components/shared/card'
import type { ConnectionGenre, ConnectionService } from './catalog'
import styles from './connections.module.css'

/** on=つながっている、started=途中、off=まだ、unknown=読めなかった。 */
export type ConnectionState = 'on' | 'started' | 'off' | 'unknown'

const GENERIC = { mail: Mail, plug: Plug, bot: Bot } as const

function ServiceIcon({ service }: { service: ConnectionService }) {
  if (service.icon) return <img className={styles.icon} src={`/service-icons/${service.icon}.webp`} alt="" width={40} height={40} loading="lazy" />
  const Icon = GENERIC[service.generic ?? 'plug']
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

function Row({ service, state, onOpen }: { service: ConnectionService; state: ConnectionState; onOpen: (site: string) => void }) {
  const { site, href = '' } = service
  if (state === 'on') {
    const body = <><ServiceIcon service={service} /><Words service={service} /><span className={styles.on}><Check size={16} aria-hidden="true" />連携中</span><ChevronRight size={16} aria-hidden="true" className={styles.go} /></>
    return site
      ? <button type="button" className={styles.row} onClick={() => onOpen(site)}>{body}</button>
      : <Link prefetch={false} href={href} className={styles.row}>{body}</Link>
  }
  const label = state === 'started' ? 'つづける' : state === 'unknown' ? '確かめる' : '連携'
  return (
    <div className={styles.row}>
      <ServiceIcon service={service} />
      <Words service={service} />
      {site
        ? <Button size="compact" aria-label={`${service.name}を${label}`} onClick={() => onOpen(site)}>{label}</Button>
        : <Button size="compact" aria-label={`${service.name}を${label}`} href={href}>{label}</Button>}
    </div>
  )
}

/** つなげるサービスを、ジャンルごとに1つずつ並べる。 */
export default function ConnectionList({ genres, states, onOpen }: { genres: ConnectionGenre[]; states: Record<string, ConnectionState>; onOpen: (site: string) => void }) {
  return genres.map((genre) => (
    <Card key={genre.title} appearance="outlined" layout="vertical" padding="default" gap="normal">
      <CardHeader title={genre.title} />
      <ul className={styles.rows}>
        {genre.services.map((service) => (
          <li key={service.key}><Row service={service} state={states[service.key] ?? 'off'} onOpen={onOpen} /></li>
        ))}
      </ul>
    </Card>
  ))
}
