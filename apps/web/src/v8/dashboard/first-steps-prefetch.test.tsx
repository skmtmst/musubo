// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { AnchorHTMLAttributes } from 'react'
import { FirstStepsCard } from './first-steps'

vi.mock('@/components/shared/list-navigation', () => ({
  default: ({ prefetch, ...props }: AnchorHTMLAttributes<HTMLAnchorElement> & { prefetch?: boolean }) =>
    <a {...props} data-test-prefetch={String(prefetch)} />,
}))
afterEach(cleanup)

it('表示されている行の移動先をクリック前に先読みし、隠した行は先読みしない', () => {
  const summary = { done: 0, total: 1, steps: [{ key: 'accounts', label: 'LINEアカウントをつなぐ', href: '/accounts', link: '開く →', done: false, state: 'todo' as const }] }
  const view = render(<FirstStepsCard summary={summary} folded={false} onToggle={() => {}} role="owner" />)
  expect(screen.getByRole('link').getAttribute('data-test-prefetch')).toBe('true')
  view.rerender(<FirstStepsCard summary={summary} folded role="owner" onToggle={() => {}} />)
  expect(screen.getByRole('link', { hidden: true }).getAttribute('data-test-prefetch')).toBe('undefined')
  view.rerender(<FirstStepsCard summary={summary} folded={false} role="viewer" readOnly onToggle={() => {}} />)
  expect(screen.queryByRole('link')).toBeNull()
})
