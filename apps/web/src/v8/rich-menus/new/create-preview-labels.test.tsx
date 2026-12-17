// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { MenuContent } from './create-preview'

/* LINEでの見え方：画像には面の名前が描いてあるので、画像の上に名前を重ねない（二重に見えるため）。 */
afterEach(cleanup)
const areas = [{ x: 0, y: 0, w: 1250, h: 843, label: '予約する', intent: 'url' as const }]

it('画像があるときは面の線だけを重ね、面の呼び名を出さない', () => {
  const { container } = render(<MenuContent size="large" imageUrl="/img/menu.png" areas={areas} pages={[]} activePageId={null} />)
  expect(container.textContent).not.toContain('予約する')
  expect(container.querySelectorAll('[aria-hidden="true"] > span')).toHaveLength(1)
})

it('画像が無いときは面の名前を出す', () => {
  const { container } = render(<MenuContent size="large" imageUrl={null} areas={areas} pages={[]} activePageId={null} />)
  expect(container.textContent).toContain('予約する')
})
