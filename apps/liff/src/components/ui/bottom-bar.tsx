import type { ReactNode } from 'react';
import styles from './bottom-bar.module.css';

/** 進む操作・選んだ内容・戻る操作を画面の下に固定する。floating は帯の上に浮かせる操作で、帯の中身が無い時は画面の下に浮かせる。 */
export default function BottomBar({ children, appearance, floating }: { children?: ReactNode; appearance?: 'form' | 'stamp'; floating?: ReactNode }) {
  if (floating && !children) return <div data-liff-bottom-bar className={`${styles.bar} ${styles.bare}`}><div className={styles.floating}>{floating}</div></div>;
  return <div data-liff-bottom-bar className={`${styles.bar} ${appearance === 'stamp' ? styles.stamp : ''}`}>
    {floating ? <div className={`${styles.floating} ${styles.above}`}>{floating}</div> : null}
    <div className={styles.content}>{children}</div>
  </div>;
}
