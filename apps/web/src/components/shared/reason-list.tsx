'use client'

import { useId, type HTMLAttributes } from 'react'
import TruncatedText from './truncated-text'
import styles from './reason-list.module.css'

export interface ReasonListItem {
  id: string
  /** だれ・どこの理由か。1行で出し、入り切らない時は吹き出しで全部読める。 */
  subject: string
  /** 名前をまとめた時の、全部の名前。 */
  subjectFull?: string
  /** 理由の全文。省略せずに折り返す。 */
  text: string
}

/** 表の下に置く理由の一覧。札には短い言葉だけを出し、全文はここで読む。0件なら何も出さない。 */
export default function ReasonList({ title, items, ...props }: Omit<HTMLAttributes<HTMLDivElement>, 'children' | 'className' | 'title'> & {
  title: string
  items: readonly ReasonListItem[]
}) {
  const titleId = useId()
  if (items.length === 0) return null
  return (
    <div {...props} className={styles.reasons}>
      <p id={titleId} className={styles.title}>{title}</p>
      <ul className={styles.list} aria-labelledby={titleId}>
        {items.map((item) => (
          <li key={item.id} className={styles.item}>
            <span className={styles.subject}><TruncatedText value={item.subject} fullText={item.subjectFull} /></span>
            <span className={styles.text}>{item.text}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}
