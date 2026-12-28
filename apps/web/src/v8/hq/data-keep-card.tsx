'use client'

import Card from '@/components/shared/card'
import TextLink from '@/components/shared/text-link'
import { useAccount } from '@/contexts/account-context'
import { DATA_RETENTION_DAYS, dataKeptUntilJst } from '@line-crm/shared'
import styles from './data-keep-card.module.css'

export const keptUntilLabel = (endAt: string) => new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo', year: 'numeric', month: 'long', day: 'numeric',
}).format(new Date(`${dataKeptUntilJst(endAt)}T12:00:00+09:00`))

/** 利用を終了する人へ、データがいつまで残るかと、先に保存する場所を案内する。 */
export default function DataKeepCard({ endAt, lineAccountId, saves = ['booking'], endedLines = false, ended = false, unpaid = false }: {
  /** 終了する（した）時刻。分からない時は日付を出さない。 */
  endAt?: string
  lineAccountId?: string | null
  /** 予約のうち、まとめて書き出せる物。飲食店の予約台帳には書き出しが無いので空になる。 */
  saves?: Array<'booking' | 'event'>
  /** 前に終了したLINEがあるか。会社の契約が終わると、そのLINEのデータも消える。 */
  endedLines?: boolean
  ended?: boolean
  unpaid?: boolean
}) {
  const { setSelectedAccountId } = useAccount()
  // 保存する画面は店ごと。終了するLINEを選んでから移る。
  const select = () => { if (lineAccountId) setSelectedAccountId(lineAccountId) }
  return <div className={styles.wrap}><Card as="section" padding="default" aria-labelledby="data-keep-title">
    <h2 id="data-keep-title" className={styles.title}>{endAt ? `データは${keptUntilLabel(endAt)}まで残ります`
      : `データは終了から${DATA_RETENTION_DAYS}日残ります`}</h2>
    <p className={styles.lead}>その後は消え、元に戻せません。ログインもできなくなります。必要なものは、先に保存してください。{ended
      && (unpaid ? <><br />それまでに未払いを支払って利用を再開すると、データは消えません。</> : <><br />それまでに利用を再開すると、データは消えません。</>)}</p>
    <ul className={styles.links} aria-label="データを保存する場所">
      <li><TextLink href="/friends/migrations" onClick={select}>友だちを保存する</TextLink></li>
      {saves.includes('booking') && <li><TextLink href="/booking/bookings?view=list&status=all" onClick={select}>予約を保存する</TextLink></li>}
      {saves.includes('event') && <li><TextLink href="/events" onClick={select}>イベント予約を保存する</TextLink></li>}
      <li><TextLink href="/form-submissions" onClick={select}>フォームの回答を保存する</TextLink></li>
      <li><TextLink href="/hq/billing">請求書を開く</TextLink></li>
    </ul>
    <p className={styles.note}>{endedLines && <>前に終了したLINEのデータも消えます。LINEごとに保存してください。<br /></>}フォームの回答は、フォームごとに開き、期間を「すべて」にして保存します。<br />{saves.includes('event') && <>イベント予約は、開催回ごとに保存します。<br /></>}{saves.length ? '' : '予約・'}トーク・タグ・友だち情報は、まとめて保存できません。</p>
  </Card></div>
}
