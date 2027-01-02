import { menuPrice, type MenuViewItem } from './menu-item.js';
import styles from './menu.module.css';

/** 値段と「税込・1名」。文字が大きい端末で折り返しても、上下がくっつかない。 */
export default function MenuPrice({ item }: { item: MenuViewItem }) {
  if (item.price === null) return null;
  const course = item.kind === 'course';
  return (
    <p className={styles.price}>
      <strong className={`liff-num text-ink ${course ? 'text-[22px]' : 'text-base'}`}>{menuPrice(item.price)}</strong>
      <span className={styles.perGuest}>{course ? '税込・1名' : '税込'}</span>
    </p>
  );
}
