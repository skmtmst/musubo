import styles from './waiting-dot.module.css'

/** 相手の操作を待っている印。意味は隣の文で伝えるので、読み上げない。 */
export default function WaitingDot() {
  return <span aria-hidden="true" className={styles.dot} />
}
