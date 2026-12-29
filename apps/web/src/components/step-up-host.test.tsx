// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

const place = vi.hoisted(() => ({ path: '/friends' }))
vi.mock('next/navigation', async (original) => ({ ...await original<typeof import('next/navigation')>(), usePathname: () => place.path }))
vi.mock('@/contexts/account-context', async (original) => ({ ...await original<typeof import('@/contexts/account-context')>(), useOptionalAccount: () => ({ selectedAccountId: 'a' }) }))

import { ApiError } from '@/lib/api'
import { withStepUpWindow } from '@/lib/api/transport/step-up-window'
import StepUpHost from './step-up-host'

afterEach(() => { cleanup(); place.path = '/friends' })
const refuse = () => vi.fn(async () => { throw new ApiError(401, '本人確認してください', 'STEP_UP_REQUIRED') })
const ask = (run: () => Promise<never>) => withStepUpWindow('data.export', '書き出し・保存', run).then(() => 'done', () => 'stopped')

it('窓を出したまま画面を移るか消えたら、待ちを終わらせ、次の操作でまた窓を出す', async () => {
  const view = render(<StepUpHost />)
  let first!: Promise<string>
  await act(async () => { first = ask(refuse()) })
  expect(screen.getByRole('dialog')).toBeTruthy()
  place.path = '/ops'
  await act(async () => { view.rerender(<StepUpHost />) })
  await expect(first).resolves.toBe('stopped')
  expect(screen.queryByRole('dialog')).toBeNull()

  let second!: Promise<string>
  await act(async () => { second = ask(refuse()) })
  expect(screen.getByRole('dialog')).toBeTruthy()
  await act(async () => { view.unmount() })
  await expect(second).resolves.toBe('stopped')
})
