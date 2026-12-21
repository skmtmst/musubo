// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { AnchorHTMLAttributes } from 'react'
import { FirstStepsCard } from './first-steps'

vi.mock('@/components/shared/list-navigation', () => ({
  default: ({ prefetch: _prefetch, ...props }: AnchorHTMLAttributes<HTMLAnchorElement> & { prefetch?: boolean }) => <a {...props} />,
}))
afterEach(cleanup)

it('行のリンクの読み上げ名は、手順名が操作名で終わるときに同じ言葉を重ねない', () => {
  const summary = { done: 0, total: 2, steps: [
    { key: 'firstMessage', label: '予約の流れを試す', href: '/?guide=firstMessage', link: '試す →', done: false, state: 'todo' as const },
    { key: 'accounts', label: 'LINEアカウントをつなぐ', href: '/accounts', link: '開く →', done: false, state: 'todo' as const },
  ] }
  render(<FirstStepsCard summary={summary} folded={false} onToggle={() => {}} role="owner" />)
  expect(screen.getByRole('link', { name: '予約の流れを試す' })).toBeTruthy()
  expect(screen.queryByRole('link', { name: '予約の流れを試すを試す' })).toBeNull()
  expect(screen.getByRole('link', { name: 'LINEアカウントをつなぐを開く' })).toBeTruthy()
})
