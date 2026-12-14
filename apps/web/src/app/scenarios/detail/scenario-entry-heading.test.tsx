// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
const fixture = vi.hoisted(() => ({ query: '' }))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useSearchParams: () => new URLSearchParams(fixture.query),
}))
vi.mock('@/v8/scenario-detail/detail', () => ({ default: ({ scenarioId, showStarted }: { scenarioId: string; showStarted: boolean }) => <p>{scenarioId}:{String(showStarted)}</p> }))
import Page from './page'
afterEach(() => { cleanup(); fixture.query = '' })
it('対象なしでも見出しと一覧へ戻る入口を残す', () => {
  render(<Page />)
  expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
  expect(screen.getByRole('heading', { name: '見るシナリオが指定されていません' })).toBeTruthy()
  expect(screen.getByRole('link', { name: 'シナリオ一覧へ戻る' }).getAttribute('href')).toBe('/scenarios')
})
it('対象と開始直後の指定は今までどおり詳細へ渡す', () => {
  fixture.query = 'id=scenario-1&started=1'
  render(<Page />)
  expect(screen.getByText('scenario-1:true')).toBeTruthy()
})
