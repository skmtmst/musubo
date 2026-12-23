// @vitest-environment happy-dom
import React from 'react'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const source = vi.hoisted(() => ({
  current: 'ec' as 'ec' | 'musubo' | 'fail',
  accountId: 'account-a' as string | null,
}))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: source.accountId, loading: false }) }))
vi.mock('@/lib/api', () => ({
  api: {
    mileage: {
      friendsV6: async () => (source.current === 'fail'
        ? { success: false, error: 'offline' }
        : { success: true, data: { balanceSource: source.current } }),
    },
  },
}))
vi.mock('@/v8/mileage/reward-edit', () => ({ default: () => <button>保存する</button> }))
vi.mock('./earning-rules/edit/v8-earning-rule-edit', () => ({ default: () => <h1>たまる決めごとを編集</h1> }))
import RewardEditor from './rewards/edit/page'
import EditMileageRulePage from './earning-rules/edit/page'
beforeEach(() => {
  source.current = 'ec'
  source.accountId = 'account-a'
})
afterEach(cleanup)
it('ECの店は直接URLでも編集操作を表示しない', async () => {
  render(<RewardEditor />)
  expect(await screen.findByText('マイルはECで管理しています')).toBeTruthy()
  expect(screen.queryByRole('button', { name: '保存する' })).toBeNull()
})
it('たまる決めごと編集の入口はEC管理・アカウント未選択・管理元取得失敗でも見出しを出して読み込みを完了する', async () => {
  const ec = render(<EditMileageRulePage />)
  expect(await screen.findByText('マイルはECで管理しています')).toBeTruthy()
  expect(ec.container.querySelector('h1, h2')?.textContent).toBe('たまる決めごとを編集')
  expect(ec.container.querySelector('[aria-busy="true"]')).toBeNull()
  cleanup()

  source.accountId = null
  const noAccount = render(<EditMileageRulePage />)
  expect(await screen.findByText('LINEアカウントを選択してください')).toBeTruthy()
  expect(noAccount.container.querySelector('h1, h2')?.textContent).toBe('たまる決めごとを編集')
  expect(noAccount.container.querySelector('[aria-busy="true"]')).toBeNull()
  cleanup()

  source.accountId = 'account-a'
  source.current = 'fail'
  const failed = render(<EditMileageRulePage />)
  expect(await screen.findByRole('heading', { level: 1, name: 'マイルの管理元を読み込めませんでした' })).toBeTruthy()
  expect(failed.container.querySelector('[data-target-missing="error"]')).not.toBeNull()
  source.current = 'musubo'
  fireEvent.click(screen.getByRole('button', { name: 'もう一度読み込む' }))
  expect(await screen.findByRole('heading', { level: 1, name: 'たまる決めごとを編集' })).toBeTruthy()
})
