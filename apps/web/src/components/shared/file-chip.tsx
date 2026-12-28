import type { ReactNode } from 'react'
import { Download, Eye, FileText, Image as ImageIcon } from 'lucide-react'
import Button from './button'
import TruncatedText from './truncated-text'
import styles from './file-chip.module.css'

/** 会話に付いたファイルの札を縦に並べる。 */
export function FileChips({ children }: { children: ReactNode }) { return <div className={styles.files}>{children}</div> }

/** ファイル1件の札。action が無い時は、押せない札にする。 */
export default function FileChip({ name, note, image, action, label, disabled, title, onPress }: {
  name: string; note: string; image: boolean; action?: 'view' | 'save'; label?: string; disabled?: boolean; title?: string; onPress?: () => void
}) {
  const Kind = image ? ImageIcon : FileText
  const inner = <>
    <Kind aria-hidden className={styles.icon} />
    <span className={styles.text}>
      <span className={styles.name}><TruncatedText value={name} /></span>
      <span className={styles.sub}>{note}</span>
    </span>
    {action === 'view' ? <Eye aria-hidden className={styles.icon} /> : action === 'save' ? <Download aria-hidden className={styles.icon} /> : null}
  </>
  return action
    ? <button type="button" className={styles.file} disabled={disabled} title={title} aria-label={label} onClick={onPress}>{inner}</button>
    : <div className={styles.file}>{inner}</div>
}

/** 窓の中で写真かPDFを見せる枠。url が無い間は、待っている文を出す。 */
export function FileStage({ name, url, image, waiting, onBroken }: { name: string; url: string | null; image: boolean; waiting: string; onBroken: () => void }) {
  if (!url) return <div className={styles.stage} role="status"><span className="text-body text-ink-secondary">{waiting}</span></div>
  if (image) return <div className={styles.stage}><img src={url} alt={name} className={styles.image} onError={onBroken} /></div>
  return <><iframe src={url} title={name} className={styles.pdf} /><div className={styles.pdfPhone}><FileText aria-hidden className={styles.icon} /><p className="text-body">PDFは別の画面で開きます。</p><Button href={url} external>PDFを開く</Button></div></>
}
