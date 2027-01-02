import type { InputHTMLAttributes } from 'react';
import { FieldError, LiffFieldLabel, TextInput } from './controls.js';
import styles from './controls.module.css';

/** 必須の1行の入力。名前・欄・直してほしい所を1つにまとめる。 */
export function TextField({ id, label, error, ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, 'id'> & { id: string; label: string; error?: string }) {
  return (
    <div className={styles.stack}>
      <LiffFieldLabel htmlFor={id} label={label} required />
      <TextInput id={id} aria-invalid={Boolean(error)} {...props} />
      {error && <FieldError>{error}</FieldError>}
    </div>
  );
}
