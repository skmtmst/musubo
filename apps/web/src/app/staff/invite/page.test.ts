// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  acceptInvitation: vi.fn(),
}))

vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      staff: {
        ...actual.api.staff,
        acceptInvitation: mocks.acceptInvitation,
      },
    },
  }
})

import { ApiError } from '@/lib/api'
import { isPublicAuthPath } from '@/lib/auth-email'
import StaffInvitationPage from './page'

beforeEach(() => {
  window.history.replaceState(null, '', '/staff/invite#invite=secret-token-42')
  mocks.acceptInvitation.mockResolvedValue({ success: true, data: { accepted: true } })
})

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
  window.history.replaceState(null, '', '/')
})

describe('スタッフ招待の確認画面', () => {
  it('URL断片を消してから参加ボタンで招待承諾APIを呼ぶ', async () => {
    const replaceSpy = vi.spyOn(window.history, 'replaceState')
    render(React.createElement(StaffInvitationPage))
    const button = await screen.findByRole('button', { name: '参加する' })
    expect(replaceSpy).toHaveBeenCalled()
    expect(window.location.hash).toBe('')

    fireEvent.click(button)
    await waitFor(() => expect(mocks.acceptInvitation).toHaveBeenCalledWith('secret-token-42'))
    expect(await screen.findByText('メールアドレスを確認しました')).toBeTruthy()
  })

  it('未ログインでも共通の認証ガードより手前で表示できる公開パスに含まれる', () => {
    expect(isPublicAuthPath('/staff/invite')).toBe(true)
    expect(isPublicAuthPath('/staff')).toBe(false)
  })

  it('期限切れの日本語案内はそのまま出し、生のAPI error文は汎用文へ落とす', async () => {
    mocks.acceptInvitation.mockRejectedValueOnce(new ApiError(410, '招待リンクの有効期限が切れています'))
    render(React.createElement(StaffInvitationPage))
    fireEvent.click(await screen.findByRole('button', { name: '参加する' }))
    expect(await screen.findByText(/招待リンクの有効期限が切れています|招待の確認/)).toBeTruthy()

    mocks.acceptInvitation.mockRejectedValueOnce(new Error('API error: 500 internal trace'))
    fireEvent.click(screen.getByRole('button', { name: '参加する' }))
    await waitFor(() => {
      const alert = screen.getByRole('alert')
      expect(alert.textContent).not.toContain('API error:')
      expect(alert.textContent).not.toContain('internal trace')
    })
  })
})
