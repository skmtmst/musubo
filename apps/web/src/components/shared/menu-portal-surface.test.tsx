// @vitest-environment happy-dom
import { afterEach, expect, test } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import MenuPortal from './menu-portal'
import styles from './menu-portal.module.css'

/* 影と角丸は器が持つ。class を渡さない器は共通の浮きの面になり、角丸は中の面と同じ名前で選ぶ。 */
afterEach(cleanup)

const portalOf = (id: string) => screen.getByTestId(id).closest<HTMLElement>('[data-menu-portal]')!

test('class を渡さない器は、浮きの影と角丸の面になり、角丸は既定で card', () => {
  const anchor = document.body.appendChild(document.createElement('button'))
  render(<MenuPortal open getAnchor={() => anchor} onClose={() => {}}><span data-testid="plain">候補</span></MenuPortal>)
  expect(portalOf('plain').classList.contains(styles.floatSurface)).toBe(true)
  expect(portalOf('plain').dataset.radius).toBe('card')
  expect(portalOf('plain').style.boxShadow).toBe('')
})

test('角丸は中の面に合わせて選べる', () => {
  const anchor = document.body.appendChild(document.createElement('button'))
  render(<MenuPortal open radius="panel" getAnchor={() => anchor} onClose={() => {}}><span data-testid="panel">候補</span></MenuPortal>)
  expect(portalOf('panel').dataset.radius).toBe('panel')
})

test('class を渡した器は、その class が見た目を持ち、共通の面を重ねない', () => {
  const anchor = document.body.appendChild(document.createElement('button'))
  render(<MenuPortal open className="own-surface" getAnchor={() => anchor} onClose={() => {}}><span data-testid="own">候補</span></MenuPortal>)
  expect(portalOf('own').classList.contains('own-surface')).toBe(true)
  expect(portalOf('own').classList.contains(styles.floatSurface)).toBe(false)
  expect(portalOf('own').dataset.radius).toBeUndefined()
})
