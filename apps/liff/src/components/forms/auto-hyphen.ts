import type { ChangeEvent, FocusEvent } from 'react';

/**
 * 打った番号に、ハイフンを自動で入れる。
 * 途中の文字を直している間は、カーソルが飛ばないように整えず、欄を出る時に整える。
 */
export function autoHyphen(format: (value: string) => string, onValue: (value: string) => void) {
  return {
    onChange: (event: ChangeEvent<HTMLInputElement>) => {
      const { value, selectionStart } = event.target;
      onValue(selectionStart === null || selectionStart === value.length ? format(value) : value);
    },
    onBlur: (event: FocusEvent<HTMLInputElement>) => onValue(format(event.target.value)),
  };
}
