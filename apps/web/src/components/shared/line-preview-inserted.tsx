import { Fragment, type ReactNode } from 'react'
import styles from './line-preview.module.css'

/** 本文の URL は途中で折らず1行にし、入らないときは末尾を「…」にする（全文は title）。 */
export function withUrlLines(text: string): ReactNode {
  const parts = text.split(/(https?:\/\/[^\s]+)/g)
  if (parts.length === 1) return text
  return parts.map((part, index) => index % 2 === 1
    ? <span key={index} className={styles.urlLine} title={part}>{part}</span>
    : <Fragment key={index}>{part}</Fragment>)
}

/** 吹き出しの中で、差し込みが置き換わった所。文字の出し方は本文と同じで、地の色だけを足す。 */
export function LinePreviewInserted({ children }: { children: string }) {
  return <mark className={styles.inserted} data-line-preview-part="inserted">{withUrlLines(children)}</mark>
}

/** まだ入れていない差し込みの場所。届く文字と間違えないよう、点線の枠で示す。 */
export function LinePreviewInsertBlank({ children }: { children: string }) {
  return <span className={styles.insertBlank} data-line-preview-part="insert-blank">{children}</span>
}
