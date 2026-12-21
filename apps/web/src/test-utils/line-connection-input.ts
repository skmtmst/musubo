import { fireEvent } from '@testing-library/react'

/**
 * 今の項目を済ませて次へ進む操作。
 * ［次のステップ］が押せるなら押す。押せない（入力が足りない・最後の項目）ときは、
 * 欄から離れて、欄の下の確かめだけを出す。
 */
export function confirmConnectionInput() {
  const card = document.querySelector('[data-connection-input]')
  const next = [...(card?.querySelectorAll('button') ?? [])].find(button => button.textContent === '次のステップ')
  if (next && !next.disabled) { fireEvent.click(next); return }
  card?.querySelectorAll('input:not([type=checkbox])').forEach(field => fireEvent.blur(field))
}
