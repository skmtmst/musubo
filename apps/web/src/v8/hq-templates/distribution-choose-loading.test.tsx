// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ChooseStep } from './distribution-window-steps'

afterEach(cleanup)
const props = { accounts: [], selected: [], busy: false, search: '', onSearch: vi.fn(), onToggle: vi.fn(), onToggleAll: vi.fn(), status: () => null }

it('アカウントを読んでいる間は「選択できるアカウントがありません」と決めつけない', () => {
  const view = render(<ChooseStep {...props} loading />)
  expect(screen.getByLabelText('アカウントを読み込んでいます')).toBeTruthy()
  expect(screen.queryByText('選択できるアカウントがありません')).toBeNull()
  view.rerender(<ChooseStep {...props} />)
  expect(screen.getByText('選択できるアカウントがありません')).toBeTruthy()
})
