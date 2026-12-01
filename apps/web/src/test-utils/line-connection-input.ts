import { fireEvent } from '@testing-library/react'

/** 確認の行だけのカードは最後の項目で進む。テキストのカードはEnterで確かめる。 */
export function confirmConnectionInput() {
  const card = document.querySelector('[data-connection-input]')
  const field = card?.querySelector('input:not([type=checkbox])')
  if (field) fireEvent.keyDown(field, { key: 'Enter' })
}
