import { act } from 'react'
import { fireEvent, within } from '@testing-library/react'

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
