import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { CardHeader } from '@/components/shared/card'
import DateField from '@/components/shared/date-field'
import { SaveErrorField } from '@/components/shared/save-form-errors'
import { isDetailColumnsCollapsedWidth, useDetailColumnsCollapsed } from '@/components/templates/detail-columns'
import { dayLabel } from './format'
import styles from './inventory.module.css'

export default function StockListHeading({ date, busy, onChange, action, notes }: {
  date: string
  busy: boolean
  /** 日付と同じ段の右に置く、その日に対する操作。 */
  action?: ReactNode
  /** 説明と日付の段の間に置く案内。日付と表を離さない。 */
  notes?: ReactNode
  onChange: (date: string) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const templateCollapsed = useDetailColumnsCollapsed()
  const [fallbackCollapsed, setFallbackCollapsed] = useState(false)
  useLayoutEffect(() => {
    if (templateCollapsed !== null) return
    const frame = ref.current?.closest('[data-page-template]')
    if (!frame) return
    const measure = () => setFallbackCollapsed(isDetailColumnsCollapsedWidth(frame.getBoundingClientRect().width))
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(frame)
    return () => observer.disconnect()
  }, [templateCollapsed])
  const asideCollapsed = templateCollapsed ?? fallbackCollapsed
  const handleChange = (next: string) => {
    if (busy) return
    onChange(next)
  }
  const meta = asideCollapsed
    ? '予約台帳の予約から、埋まっている卓と空きを出します。行を選び「この時間帯の卓を見る」で空席の状況を確認できます'
    : '予約台帳の予約から、埋まっている卓と空きを出します。行を押すと右に空席の状況が出ます'
  return <div ref={ref} className={styles.stockHead}>
    <CardHeader size="stacked" titleId="rs-stock-title" title={`時間帯ごとの在庫・${dayLabel(date)}`} meta={<>席数はその時間帯に滞在するお客さまの配分です。入店できる時刻は、コースの所要時間が営業時間内に収まるかで決まります。<br />{meta}</>} />
    {notes}
    <div className={styles.stockDateRow}>
      <span className={styles.datePicker}><SaveErrorField names={["date"]}><DateField displayFormat="short" aria-label="在庫の日付" value={date} disabled={busy} onChange={handleChange} /></SaveErrorField></span>
      {action}
    </div>
  </div>
}
