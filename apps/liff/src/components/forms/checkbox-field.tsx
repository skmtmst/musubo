import type { InputHTMLAttributes } from 'react';
import { ChoiceInput } from './controls';
import styles from './controls.module.css';

/**
 * 確認への同意など、選択肢のカードにしないチェック欄。
 * 管理画面の見本が読む controls.tsx とは分け、お客さま画面だけが読む。
 */
export function CheckboxField({ label, note, ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & { label: string; /** 選ぶと何が起きるか。欄の下に小さく出す。 */ note?: string }) {
  if (note) return <label className={styles.checkboxWithNote}><ChoiceInput {...props} type="checkbox" /><span className="text-sm font-semibold text-ink">{label}</span><span className="col-start-2 text-xs leading-5 text-liff-sub">{note}</span></label>;
  return <label className={styles.checkboxField}><ChoiceInput {...props} type="checkbox" />{label}</label>;
}
