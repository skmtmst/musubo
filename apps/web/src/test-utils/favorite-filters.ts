import { fireEvent, screen } from '@testing-library/react'

/** 条件の選択・件数の検証は、実物の共通メニューを開いて行う。 */
export function favoriteFiltersMenu() {
  const trigger = screen.getByRole('button', { name: /^よく使う絞り込み/ })
  if (trigger.getAttribute('aria-expanded') !== 'true') fireEvent.click(trigger)
  return screen.getByRole('menu')
}
