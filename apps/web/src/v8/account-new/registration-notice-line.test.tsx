// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import RegistrationNoticeLine from './registration-notice-line'

const requests = vi.hoisted(() => ({ status: vi.fn(), issue: vi.fn() }))
vi.mock('@/lib/api', () => ({
  api: { hqNotices: { lineRegistrationStatus: requests.status, lineRegistration: requests.issue } },
}))
vi.mock('@/lib/qr-image', () => ({ qrToDataURL: async () => 'data:image/png;base64,iVBORw0KGgo=' }))

beforeEach(() => {
  vi.resetAllMocks()
  requests.status.mockResolvedValue({ success: true, data: { linked: false } })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('登録完了後の通知専用LINE', () => {
  it('明示して開くまでコードを発行せず、QRとコードを同じカードに出す', async () => {
    requests.issue.mockResolvedValue({ success: true, data: { available: true, linked: false,
      code: '123456', codeExpiresAt: new Date(Date.now() + 2 * 60_000).toISOString(), addFriendUrl: 'https://line.me/R/ti/p/@fixture' } })
    render(<RegistrationNoticeLine />)
    await waitFor(() => expect(requests.status).toHaveBeenCalled())
    expect(requests.issue).not.toHaveBeenCalled()
    expect(screen.queryByText('123456')).toBeNull()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '連携する' })) })
    expect(screen.getByRole('img', { name: '通知専用LINEの友だち追加QRコード' })).toBeTruthy()
    expect(screen.getByText('123456')).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '閉じる' }))
    expect(screen.queryByText('123456')).toBeNull()
  })

  it('運営側で未設定なら、友だち追加やコードの案内を出さない', async () => {
    requests.issue.mockResolvedValue({ success: true, data: { available: false } })
    render(<RegistrationNoticeLine />)
    fireEvent.click(screen.getByRole('button', { name: '連携する' }))
    await screen.findByText(/通知専用LINEはまだ運営側で設定されていません/)
    expect(screen.queryByRole('img', { name: '通知専用LINEの友だち追加QRコード' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'もう一度読み込む' })).toBeNull()
  })
})
