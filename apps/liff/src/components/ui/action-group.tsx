import type { ReactNode } from 'react';
import styles from './action-group.module.css';

/** 操作名を途中で折らず、収まらない時は行ごと次へ送る。 */
export default function ActionGroup({ children }: { children: ReactNode }) {
  return <div className={styles.group} data-liff-action-group>{children}</div>;
}
