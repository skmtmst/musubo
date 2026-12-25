import { DEFAULT_MUSUBO_PRICE_SCHEDULE, formatYen, friendAllowanceForLineCount } from '@line-crm/shared'
import Card from '@/components/shared/card'
import styles from './price-guide.module.css'

const price = DEFAULT_MUSUBO_PRICE_SCHEDULE
const people = (lineCount: number) => `${friendAllowanceForLineCount(lineCount, price).toLocaleString('ja-JP')}人`

/** 単価は申込の画面と同じ正本（packages/shared の musubo-pricing）から出す。 */
const ROWS: { name: string; note?: string; unit?: string; value: string }[] = [
  { name: 'LINE 1個目', value: formatYen(price.firstLineYen) },
  { name: 'LINE 2〜5個目', unit: '1個につき', value: formatYen(price.secondToFifthLineYen) },
  { name: 'LINE 6〜10個目', unit: '1個につき', value: formatYen(price.sixthToTenthLineYen) },
  { name: '統括', note: 'LINEが2個以上のときだけかかります', value: formatYen(price.headquartersYen) },
  {
    name: '友だちの追加',
    note: `LINE 1個は${people(1)}、2〜5個は${people(2)}、6〜10個は${people(6)}まで基本料金に含みます。ブロックした人は数えません`,
    unit: `${price.extraFriendBlockSize / 10_000}万人ごとに`, value: formatYen(price.extraFriendBlockYen),
  },
  {
    name: 'Googleビジネス・Instagramの追加',
    note: 'LINE 1個につき、それぞれ1個まで基本料金に含みます。2個目からは、多いほうの数で計算します',
    unit: '1個につき', value: formatYen(price.linkedAccountSlotYen),
  },
  { name: 'LINE 11個以上', note: 'Googleビジネス・Instagramが11個以上のときも同じです', value: '個別にお見積もり' },
]

/** いまの料金の単価表。契約の記録が無い統括の「請求」に出す。 */
export default function PriceGuide() {
  return (
    <Card as="section" layout="vertical" padding="default" gap="normal" data-design="PriceGuide">
      <div className={styles.head}>
        <h2 className={styles.title}>料金</h2>
        <span className={styles.note}>1か月・税込</span>
      </div>
      <dl className={styles.rows}>
        {ROWS.map((row) => (
          <div className={styles.row} key={row.name}>
            <dt className={styles.name}>{row.name}{row.note ? <span className={styles.note}>{row.note}</span> : null}</dt>
            <dd className={styles.value}>{row.unit ? <span className={styles.note}>{row.unit}</span> : null}{row.value}</dd>
          </div>
        ))}
      </dl>
      <p className={styles.note}>年払いは、LINEの料金だけ10%引きになります。</p>
    </Card>
  )
}
