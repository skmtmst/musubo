// @vitest-environment happy-dom
import { afterEach, expect, test } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useRef, useState } from 'react'
import MenuPortal from './menu-portal'

afterEach(() => { cleanup(); document.querySelectorAll('[data-test-modal]').forEach(node => node.remove()) })

test.each(['native', 'ordinary', 'closed'] as const)('メニューの出し先は押し元の窓に従う（%s）', mode => {
  const modal = document.createElement(mode === 'ordinary' ? 'div' : 'dialog')
  modal.setAttribute('data-test-modal', '')
  if (mode === 'native') modal.setAttribute('open', '')
  if (mode === 'ordinary') { modal.setAttribute('role', 'dialog'); modal.setAttribute('aria-modal', 'true') }
  const anchor = document.createElement('button')
  modal.appendChild(anchor); document.body.appendChild(modal)
  render(<MenuPortal open getAnchor={() => anchor} onClose={() => {}}><span data-testid="candidate">選べる候補</span></MenuPortal>)
  const portal = screen.getByTestId('candidate').closest('[data-menu-portal]')!
  expect(portal.parentElement).toBe(mode === 'native' ? modal : document.body)
})

test('ネイティブ窓のメニューから開く次の候補も同じ窓に出す', () => {
  function Menus() {
    const first = useRef<HTMLButtonElement>(null), second = useRef<HTMLButtonElement>(null)
    const [nested, setNested] = useState(false)
    return <dialog open><button ref={first}>開く</button><MenuPortal open getAnchor={() => first.current} onClose={() => {}}><button ref={second} onClick={() => setNested(true)}>次の候補</button><MenuPortal open={nested} getAnchor={() => second.current} onClose={() => setNested(false)}><span data-testid="nested">深い候補</span></MenuPortal></MenuPortal></dialog>
  }
  render(<Menus />)
  fireEvent.click(screen.getByRole('button', { name: '次の候補' }))
  const portal = screen.getByTestId('nested').closest('[data-menu-portal]')!
  expect(portal.parentElement?.tagName).toBe('DIALOG')
})
