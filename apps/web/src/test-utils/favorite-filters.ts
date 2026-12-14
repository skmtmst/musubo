import { act } from 'react'
import { fireEvent, screen, within } from '@testing-library/react'

/** 利用者と同じ入口から一覧の絞り込みを開く。portalはbodyで探す。 */
export async function openFavoriteFilters(scope: HTMLElement = document.body): Promise<HTMLElement> {
  const trigger = within(scope).getByRole('button', { name: /^よく使う絞り込み/ })
  if (trigger.getAttribute('aria-expanded') !== 'true') {
    await act(async () => { fireEvent.click(trigger) })
  }
  return within(document.body).getByRole('menu', { name: 'よく使う絞り込み' })
}

export async function chooseFavoriteFilter(name: string | RegExp, scope?: HTMLElement): Promise<void> {
  const menu = await openFavoriteFilters(scope)
  const item = within(menu).getByRole('menuitem', { name })
  await act(async () => { fireEvent.click(item) })
}

/** 同期的な描画確認で、条件と件数を共通メニューから読む。 */
export function favoriteFiltersMenu() {
  const trigger = screen.getByRole('button', { name: /^よく使う絞り込み/ })
  if (trigger.getAttribute('aria-expanded') !== 'true') fireEvent.click(trigger)
  return screen.getByRole('menu', { name: 'よく使う絞り込み' })
}
