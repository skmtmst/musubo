import type { InputHTMLAttributes } from 'react';
import { FieldError, LiffFieldLabel, TextInput } from './controls.js';

/** 必須の1行の入力。名前・欄・直してほしい所を1つにまとめる。 */
export function TextField({ id, label, error, ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, 'id'> & { id: string; label: string; error?: string }) {
  return (
    <div>
      <LiffFieldLabel htmlFor={id} label={label} required />
      <TextInput id={id} aria-invalid={Boolean(error)} {...props} />
      {error && <FieldError>{error}</FieldError>}
    </div>
  );
}
