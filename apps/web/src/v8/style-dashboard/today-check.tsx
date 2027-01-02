'use client'
import { useId, useRef, type ReactNode } from 'react'
import { Check, CheckCheck, ChevronLeft, Clock, MessageCircle, RotateCcw, Send, TriangleAlert } from 'lucide-react'
import Card from '@/components/shared/card'
import Button from '@/components/shared/button'
import ErrorCountBadge from '@/components/shared/error-count-badge'
import IconButton from '@/components/shared/icon-button'
import { useSideRail } from '@/components/shared/use-side-rail'
import HelpTip from '@/components/shared/help-tip'
import TextLink from '@/components/shared/text-link'
import { DisclosureItem, DisclosureToggle } from '@/components/shared/disclosure'
import rail from '@/components/shared/today-check-rail.module.css'
import StatusBadge from '@/components/shared/status-badge'
import { ReservationSource } from '@/components/shared/booking-presentation'
import { formatCount } from '@/lib/format'
import { withoutAcknowledged } from './adapter'
import type { IndustryStyle, StyleSideCard } from './model'
import type { NewBookingAck } from './use-new-booking-ack'
import { initialTodayCheckOpen, useTodayCheckFolded, useTodayCheckOpen } from './use-today-check-open'
import styles from './style-dashboard.module.css'

/*
 * 業種ダッシュボードの右の列「今日の確認」。1枚の白いカードに項目（新着予約・お支払い・業種の項目）を並べ、項目ごとに開け閉めする。
 * 閉じていても見出しの下に件数・最新の予約・要点を出す（中身が無い時は灰色の「なし」「—」）。取れない値は「—」のまま（見本の値で埋めない）。
 * 行き先（一覧・準備中の窓）は開閉とは別の押し口。項目の書く操作は今までの右の列と同じく書ける人だけに出し、閲覧のみ・役割の確認中は出さない。
 * 飲食の新着予約の確認済みにする操作（ack）は、送れない人にも隠さず灰色の押せない形で出し、理由を吹き出しで伝える（ackLock）。
 * 確認済みにした行は一覧から外れ、直前の分はカードの中で未確認に戻せる。
 * 開き方は useTodayCheckOpen が本人・アカウント・スタイルごとに覚える。
 */
export function TodayCheck({ cards: given, accountId, style, canWrite, onAction, extra, bodies, ack, ackLock }: {
  cards: StyleSideCard[]
  accountId: string | null
  style: IndustryStyle
  /** 書ける人か。役割が分からない間も false にする（書く操作を出さない）。 */
  canWrite: boolean
  onAction: (card: StyleSideCard) => void
  /** 項目の中身の下に添える物（お支払いの試験モードの印など）。 */
  extra?: Partial<Record<string, ReactNode>>
  /** 項目の中身を別の口から読んだ行に差し替える（席のキャンセル待ちなど）。渡さない項目は値の行のまま。 */
  bodies?: Partial<Record<string, ReactNode>>
  /** 飲食の新着予約を確認済みにする操作。active の時だけ押せる。 */
  ack?: NewBookingAck
  /**
   * 送れない人（閲覧のみ・予約を編集できない人・閲覧の代理ログイン中・役割の確認中）に、確認の操作を押せない形で出す。
   * reason があれば灰色＋理由の吹き出し、無ければ（役割の確認中）理由なしの押せない形。押しても送らない。
   */
  ackLock?: { reason?: string }
}) {
  const titleId = useId()
  const contentId = useId()
  const acking = ack?.active ? ack : undefined
  // 確認済みにした分は口が読み直すまで待たずに外し、件数・要約・畳んだ時の札も同じ数にする。
  const cards = acking ? given.map((card) => (card.id === 'new' ? withoutAcknowledged(card, acking.hidden) : card)) : given
  const { folded, toggle } = useTodayCheckFolded(accountId, style)
  // 覚えた開き方が無い時は件数で開くので、全部を確認済みにしても戻す操作が見えるよう、その間は新着予約を開いたままにする。
  const holdNew = acking?.holdOpen ? [...new Set([...initialTodayCheckOpen(cards), 'new'])] : undefined
  const { isOpen, setOpen } = useTodayCheckOpen(accountId, style, cards, '', holdNew)
  const actionOf = (card: StyleSideCard): ReactNode => {
    if (card.link) return <TextLink href={card.link.href}>{card.link.label}</TextLink>
    if (!card.action || !canWrite) return null
    return (
      <Button variant="text" size="inline" onClick={() => onAction(card)}>
        {card.action.icon === 'line' ? <MessageCircle size={16} aria-hidden="true" /> : <Send size={16} aria-hidden="true" />}
        {card.action.label}
      </Button>
    )
  }
  /* 細い帯は飲食の盤だけ。ほかの業種の畳み方は変えない。 */
  const headRef = useRef<HTMLDivElement>(null)
  const canNarrow = useSideRail(headRef) && style === 'restaurant'
  const narrow = canNarrow && folded
  const unsure = cards.find((card) => card.unreadable) ?? cards.find((card) => card.pending)
  const unsureLabel = unsure ? `${unsure.title}：${unsureText(unsure)}` : ''
  const waiting = cards.reduce((sum, card) => sum + todayCheckBadgeCount(card), 0)
  return (
    <Card layout="vertical" className={narrow ? `${styles.sideCard} ${rail.rail}` : styles.sideCard} data-today-rail={narrow || undefined} contentPadding="var(--polish-space-card)" gap="var(--polish-space-card)" aria-labelledby={titleId} data-today-check>
      <div ref={headRef} className={narrow ? rail.head : styles.todayHeader}>
        <h3 id={titleId} className={styles.todayTitle}>今日の確認</h3>
        {folded && !narrow ? cards.map(card => {
          if (unsureText(card)) return <TodayCheckAlert key={card.id} card={card} />
          const badge = todayCheckBadgeText(card)
          return badge ? <StatusBadge key={card.id} tone="danger" size="micro" dot={false}>{badge}</StatusBadge> : null
        }) : null}
        {narrow ? <>
          <IconButton aria-label="今日の確認を開く" aria-expanded={false} aria-controls={contentId} onClick={toggle}><ChevronLeft size={16} aria-hidden="true" /></IconButton>
          {waiting > 0 ? <span className={rail.count}><ErrorCountBadge count={waiting} name={`確認が要るもの ${waiting}件`} /></span> : null}
          {unsure ? <span className={styles.todayRailUnreadable} role="img" aria-label={unsureLabel} title={unsureLabel}>{unsure.unreadable ? <TriangleAlert size={16} aria-hidden="true" /> : <Clock size={16} aria-hidden="true" />}</span> : null}
        </> : <DisclosureToggle open={!folded} controls={contentId} onToggle={toggle} subject="今日の確認" foldTo={canNarrow ? 'right' : 'up'} />}
      </div>
      <div id={contentId} hidden={folded}>
        {cards.map((card) => (
          <DisclosureItem key={card.id} id={`today-check-${card.id}`} title={card.title}
            summary={card.summary?.text} summaryWrap={card.summaryWrap} tone={card.summary?.tone} empty={card.summary?.empty}
            help={card.help ? <HelpTip label={`${card.title}の説明`}>{card.help}</HelpTip> : undefined}
            badge={card.badge ? <StatusBadge tone={card.badge.tone}>{card.badge.label}</StatusBadge> : undefined}
            action={actionOf(card)} open={isOpen(card.id)} onOpenChange={(next) => setOpen(card.id, next)}>
            {bodies?.[card.id] ?? (card.bookings ? <BookingRows card={card} ack={card.id === 'new' && card.unconfirmed ? acking : undefined} lock={card.id === 'new' && card.unconfirmed && !acking ? ackLock : undefined} /> : <ValueRows card={card} />)}
            {extra?.[card.id] ?? null}
          </DisclosureItem>
        ))}
      </div>
    </Card>
  )
}

/** 最新を確かめられていない時の言葉。確かめられている時は空。 */
const unsureText = (card: StyleSideCard) => (card.unreadable ? '確認できません' : card.pending ? '確認中' : '')

/** 右の列ごと閉じている時に残す、気をつけることの札。件数と「確認中」「確認できません」を出し、合わせると要約の全文が読める。 */
export function TodayCheckAlert({ card }: { card?: StyleSideCard }) {
  if (!card) return null
  const count = todayCheckBadgeText(card)
  const unsure = unsureText(card)
  const text = count && unsure ? `${count}・${unsure}` : count ?? (unsure && `注意 ${unsure}`)
  if (!text) return null
  return <span title={card.summary?.text}><StatusBadge tone={count ? 'danger' : 'warning'} size="micro" dot={false}>{text}</StatusBadge></span>
}

/** 細い帯に出す「確認が要る件数」。札に出せる件数だけを足す。 */
function todayCheckBadgeCount(card: StyleSideCard): number {
  const text = todayCheckBadgeText(card)
  return text ? Number(text.replace(/[^\d]/g, '')) || 0 : 0
}

/** 要約が明確な件数を持つ時だけ表示し、未取得・金額・曖昧な複数の数は数えない。 */
export function todayCheckBadgeText(card: StyleSideCard): string | null {
  const names: Record<string, string> = { new: '新着', pay: 'お支払い', care: '注意', waitlist: 'キャンセル待ち' }
  const label = names[card.id]
  if (!label || card.summary?.empty) return null
  let count = card.count
  if (count === undefined) {
    const text = card.summary?.text ?? ''
    if (/[—―−]/.test(text)) return null
    const matches = [...text.matchAll(/(?:^|[^\d,])(\d[\d,]*)\s*(?:件|人|名|組)/g)]
    if (matches.length !== 1) return null
    count = Number(matches[0][1].replaceAll(',', ''))
  }
  return Number.isSafeInteger(count) && (count ?? 0) > 0 ? `${label} ${count!.toLocaleString('ja-JP')}` : null
}

/**
 * 新着予約の代表の行（入った新しい順）。名前と人数・予約の経路の札・来店の日時。総数より少なければ残りの件数を添える。
 * ack を渡すと（送れる人）、行ごとの［確認済みにする］、2件以上の時の［すべて確認済みにする］
 *（画面が読み込んだ未確認の全部）、直前に確認済みにした分の［未確認に戻す］を出す。
 * lock を渡すと（送れない人）、同じ操作を押せない形で同じ場所に出す。［未確認に戻す］は何を戻すかを示さない名前で1つだけ出す。
 * 未確認の総数が読み込んだ件数より多い時（口が返す行には上限がある）は「すべて」と言わず、送る件数を示す。
 */
function BookingRows({ card, ack, lock }: { card: StyleSideCard; ack?: NewBookingAck; lock?: { reason?: string } }) {
  const bookings = card.bookings ?? []
  const total = card.count ?? bookings.length
  const rest = total - bookings.length
  const all = card.unconfirmed ?? []
  const whole = all.length >= total
  const shown = Boolean(ack || lock)
  // 送れる時は送る。送れない時は理由つきの灰色（役割の確認中は理由なしの押せない形）にし、押しても何も送らない。
  const press = (send: () => void) => (ack ? { disabled: ack.busy, onClick: send } : lock?.reason ? { lockedReason: lock.reason } : { disabled: true })
  return (
    <>
      {bookings.length ? (
        <ul className={styles.todayBookings}>
          {bookings.map((booking) => {
            const who = [booking.name, booking.people === null ? null : formatCount(booking.people, '名')].filter(Boolean).join(' ')
            return (
              <li key={booking.id} className={styles.todayBooking} data-ack={shown ? '' : undefined}>
                <span className={styles.todayBookingName} title={who}>{who}</span>
                {/* 経路を返さない口（教室の申込など）の予約には札を出さない。「経路不明」を全部の行に並べない。 */}
                {booking.source ? <span className={styles.todayBookingSource}><ReservationSource value={booking.source} label={booking.sourceName} /></span> : null}
                <span className={styles.todayBookingWhen}>{booking.when}</span>
                {shown ? (
                  <span className={styles.todayBookingAck}>
                    <Button variant="text" size="inline" aria-label={`${booking.name}を確認済みにする`} {...press(() => ack?.acknowledge([booking]))}>
                      <Check size={16} aria-hidden="true" />確認済みにする
                    </Button>
                  </span>
                ) : null}
              </li>
            )
          })}
        </ul>
      ) : total > 0 ? null : <p className={styles.todayNote}>{card.unconfirmed ? '未確認の新着予約はありません' : 'まだありません'}</p>}
      {rest > 0 ? <p className={styles.todayNote}>{bookings.length ? 'ほか ' : ''}{formatCount(rest, '件')}は一覧で見られます</p> : null}
      {shown && all.length > 1 ? (
        <div className={styles.todayAckAll}>
          <Button variant="text" size="inline" aria-label={whole ? `新着予約 ${formatCount(all.length, '件')}をすべて確認済みにする` : `新着予約のうち ${formatCount(all.length, '件')}を確認済みにする`} {...press(() => ack?.acknowledge(all))}>
            <CheckCheck size={16} aria-hidden="true" />{whole ? 'すべて確認済みにする' : `${formatCount(all.length, '件')}を確認済みにする`}
          </Button>
        </div>
      ) : null}
      {ack?.last ? <AckDone ack={ack} last={ack.last} /> : lock && bookings.length ? (
        <div className={styles.todayAckDone}>
          <span className={styles.todayAckDoneAction}>
            <Button variant="text" size="inline" aria-label="確認済みにした予約を未確認に戻す" {...press(() => undefined)}>
              <RotateCcw size={16} aria-hidden="true" />未確認に戻す
            </Button>
          </span>
        </div>
      ) : null}
    </>
  )
}

/** 直前に確認済みにした分と、それを未確認に戻す操作（カードの中の操作。知らせには付けない）。 */
function AckDone({ ack, last }: { ack: NewBookingAck; last: NonNullable<NewBookingAck['last']> }) {
  const text = `${last.name ?? formatCount(last.count, '件')}を確認済みにしました`
  return (
    <p className={styles.todayAckDone} role="status">
      <span className={styles.todayAckDoneText} title={text}>{text}</span>
      <span className={styles.todayAckDoneAction}>
        <Button variant="text" size="inline" disabled={ack.busy} aria-label={last.name ? `${last.name}を未確認に戻す` : `確認済みにした ${formatCount(last.count, '件')}を未確認に戻す`} onClick={ack.undo}>
          <RotateCcw size={16} aria-hidden="true" />未確認に戻す
        </Button>
      </span>
    </p>
  )
}

/** 項目名と値の行（取れない値は「—」）。 */
function ValueRows({ card }: { card: StyleSideCard }) {
  return (
    <dl className={styles.todayValues}>
      {card.rows.map((row) => (
        <div key={row.label} className={styles.todayValue}>
          <dt className={styles.todayValueLabel} title={row.label}>{row.label}</dt>
          {row.value ? <dd className={styles.todayValueText} data-tone={row.tone}>{row.value}</dd> : null}
        </div>
      ))}
    </dl>
  )
}
