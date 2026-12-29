import type { ReactNode } from 'react';
import Button from './button/index.js';
import styles from './option-group.module.css';

/** 横に流れる札、または格子の選択肢から、1つだけ選ぶ。 */
export default function OptionGroup({ label, look, value, options, onChange }: {
  label: string; look: 'chip' | 'choice'; value: string; options: Array<{ id: string; label: ReactNode; unavailable?: boolean }>; onChange: (id: string) => void;
}) {
  return (
    <div className={look === 'chip' ? styles.chips : styles.grid} role="radiogroup" aria-label={label}>
      {options.map((item) => <Button key={item.id} variant={look} role="radio" aria-checked={item.id === value} unavailable={item.unavailable} onClick={() => onChange(item.id)}>{item.label}</Button>)}
    </div>
  );
}
