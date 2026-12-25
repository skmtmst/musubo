// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { QuietBoundary } from './quiet-boundary'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function Broken(): React.ReactNode {
  throw new Error('見本の失敗')
}

it('むすぼんの中で失敗しても、開いている画面はそのまま残る', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  render(<><input aria-label="書きかけ" defaultValue="途中" /><QuietBoundary><Broken /></QuietBoundary></>)
  expect(screen.getByRole<HTMLInputElement>('textbox', { name: '書きかけ' }).value).toBe('途中')
})
