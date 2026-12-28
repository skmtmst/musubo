import styles from './broadcast-form-v8.module.css'

/** 手順のいちばん上。何を決める所かを問いで出し、この後どうなるかを1行で添える。 */
export function BroadcastStepLead({ title, note }: { title: string; note: string }) {
  return <div className={styles.question}><h3>{title}</h3><p className={styles.questionNote}>{note}</p></div>
}
