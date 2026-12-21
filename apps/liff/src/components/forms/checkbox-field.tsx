import type { InputHTMLAttributes } from 'react';
import { ChoiceInput } from './controls';
import styles from './controls.module.css';

/**
 * 確認への同意など、選択肢のカードにしないチェック欄。
 * 管理画面の見本が読む controls.tsx とは分け、お客さま画面だけが読む。
 */
export function CheckboxField({ label, ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & { label: string }) {
  return <label className={styles.checkboxField}><ChoiceInput {...props} type="checkbox" />{label}</label>;
}
