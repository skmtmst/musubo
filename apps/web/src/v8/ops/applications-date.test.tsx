// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/lib/api', () => ({ api: { ops: { applications: { list: async () => ({ success: true, data: [{
  id: 'sample', company_name: '見本の会社', contact_name: '見本', email: 'sample@example.invalid',
  phone: '', referral_source: '見本', created_at: 'bad-date', status: 'pending',
}] }) } } } }))
import OpsApplications from './applications'

afterEach(cleanup)
it('受付日が不正な申込も一覧に残し、日付はダッシュで表示する', async () => {
  render(<OpsApplications />)
  const row = (await screen.findByRole('link', { name: '見本の会社' })).closest('tr')!
  expect(within(row).getAllByRole('cell').at(-1)?.textContent).toBe('—')
  expect(within(row).getByText('未対応')).toBeTruthy()
})
