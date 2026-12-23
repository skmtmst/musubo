// @vitest-environment happy-dom
import React from 'react'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CONTACT_URL, isPublicAuthPath, LEGAL_LINKS, PUBLIC_AUTH_PATHS } from '@/lib/auth-email'

const nav = vi.hoisted(() => ({
  pathname: '/register',
  token: 'tok-valid',
  replace: vi.fn(),
  push: vi.fn(),
}))

const authMocks = vi.hoisted(() => ({
  authRequest: vi.fn(),
  rememberSignupEmail: vi.fn(),
  readDeviceMarker: vi.fn(() => 'dev-marker-1'),
  storeDeviceMarker: vi.fn(),
  turnstileSiteKey: 'site-key-test' as string,
  legalLinks: { terms: 'https://musubo.jp/terms/', privacy: 'https://musubo.jp/privacy/', commerce: 'https://musubo.jp/legal/' },
}))

vi.mock('next/link', () => ({
  default: ({ children, href, className }: { children: React.ReactNode; href: string; className?: string }) =>
    React.createElement('a', { href, className }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => ({ push: nav.push, replace: nav.replace, prefetch: vi.fn() }),
  usePathname: () => nav.pathname,
  useSearchParams: () => new URLSearchParams(nav.token ? `token=${nav.token}` : ''),
}))
vi.mock('@/lib/auth-email', async (importOriginal: () => Promise<typeof import('@/lib/auth-email')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    authRequest: authMocks.authRequest,
    rememberSignupEmail: authMocks.rememberSignupEmail,
    readDeviceMarker: authMocks.readDeviceMarker,
    storeDeviceMarker: authMocks.storeDeviceMarker,
    get TURNSTILE_SITE_KEY() { return authMocks.turnstileSiteKey },
    get LEGAL_LINKS() { return authMocks.legalLinks },
  }
})
vi.mock('@/components/auth/turnstile', () => ({
  default: ({ onToken }: { onToken: (token: string | null) => void }) =>
    React.createElement('button', { type: 'button', 'data-testid': 'turnstile-verify', onClick: () => onToken('ts-token-ok') }, '確認する'),
}))

import AppShell from '@/components/app-shell'
import AuthGuard from '@/components/auth-guard'
import AuthCard from '@/components/auth/auth-card'
import LoginPage from '@/app/login/page'
import RegisterPage from '@/app/register/page'
import RegisterCompletePage from '@/app/register/complete/page'
import PasswordForgotPage from '@/app/password/forgot/page'
import PasswordResetPage from '@/app/password/reset/page'

const SRC = join(__dirname, '..', '..')

beforeEach(() => {
  nav.pathname = '/register'
  nav.token = 'tok-valid'
  authMocks.turnstileSiteKey = 'site-key-test'
  authMocks.legalLinks = {
    terms: 'https://musubo.jp/terms/',
    privacy: 'https://musubo.jp/privacy/',
    commerce: 'https://musubo.jp/legal/',
  }
  authMocks.authRequest.mockReset()
  authMocks.rememberSignupEmail.mockReset()
  authMocks.storeDeviceMarker.mockReset()
  nav.replace.mockReset()
  nav.push.mockReset()
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('ログイン前の画面（ログイン・利用申込・本登録・パスワード再設定）', () => {
  it('公開認証パスにはすべて page.tsx があり、AppShell と AuthGuard は未認証のまま中身を描画する', () => {
    for (const path of PUBLIC_AUTH_PATHS) {
      expect(existsSync(join(SRC, 'app', path, 'page.tsx')), `${path} の page.tsx`).toBe(true)
      expect(isPublicAuthPath(path)).toBe(true)
    }
    nav.pathname = '/register'
    render(React.createElement(AuthGuard, null, React.createElement(AppShell, null, React.createElement('div', null, '公開中身'))))
    expect(screen.getByText('公開中身')).toBeTruthy()
    expect(nav.replace).not.toHaveBeenCalled()
  })

  it('ログイン画面はメール＋パスワードが主で、LINEログイン・申込・再設定への導線を持つ', async () => {
    authMocks.authRequest.mockResolvedValue({ ok: false, error: '認証失敗' })
    const { container } = render(React.createElement(LoginPage))
    expect(container.querySelector('[data-design-node="UufG8"]')).not.toBeNull()
    expect(container.querySelector('input[autocomplete="current-password"]')).not.toBeNull()
    expect(container.querySelector('a[href="/register"]')).not.toBeNull()
    expect(container.querySelector('a[href="/password/forgot"]')).not.toBeNull()
    expect(document.body.textContent).toContain('LINE')

    fireEvent.change(screen.getByLabelText(/メールアドレス/), { target: { value: 'user@example.com' } })
    fireEvent.change(container.querySelector('input[autocomplete="current-password"]')!, { target: { value: 'Secret1234!' } })
    fireEvent.click(screen.getByTestId('turnstile-verify'))
    fireEvent.click(screen.getByRole('button', { name: 'ログイン' }))
    await waitFor(() => expect(authMocks.authRequest).toHaveBeenCalledWith('/api/auth/password/login', expect.objectContaining({ email: 'user@example.com' })))
  })

  it('利用申込画面は会社・担当者・連絡先・きっかけ・同意・端末印を送り、メールをURLに載せない', async () => {
    authMocks.authRequest.mockResolvedValue({ ok: true, data: { sent: true } })
    const { container } = render(React.createElement(RegisterPage))
    expect(container.querySelector('[data-design-node="Bo15C"]')).not.toBeNull()
    expect(container.querySelector('input[autocomplete="new-password"]')).toBeNull()

    fireEvent.change(screen.getByLabelText(/会社名/), { target: { value: 'テスト株式会社' } })
    fireEvent.change(screen.getByLabelText(/担当者名/), { target: { value: '山田太郎' } })
    fireEvent.change(screen.getByLabelText(/メールアドレス/), { target: { value: 'apply@example.com' } })
    fireEvent.change(screen.getByLabelText(/電話番号/), { target: { value: '03-1234-5678' } })
    const selectTrigger = screen.getByRole('button', { name: 'musuboを知ったきっかけ' })
    fireEvent.click(selectTrigger)
    fireEvent.click(await screen.findByText('SNS'))
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.click(screen.getByTestId('turnstile-verify'))
    fireEvent.click(screen.getByRole('button', { name: /申し込む|送信/ }))

    await waitFor(() => expect(authMocks.authRequest).toHaveBeenCalledWith('/api/auth/register/request', expect.objectContaining({
      companyName: 'テスト株式会社',
      contactName: '山田太郎',
      email: 'apply@example.com',
      phone: '03-1234-5678',
      referralSource: 'SNS',
      agreed: true,
      deviceMarker: 'dev-marker-1',
    })))
    expect(authMocks.rememberSignupEmail).toHaveBeenCalledWith('apply@example.com')
    expect(nav.replace).toHaveBeenCalledWith('/register/sent')
  })

  it('本登録画面はtoken確認後にnew-password欄を出し、完了時に端末印を保存する', async () => {
    authMocks.authRequest
      .mockResolvedValueOnce({ ok: true, data: { email: 'new@example.com', trialDays: 30, companyName: 'テスト社', contactName: '山田' } })
      .mockResolvedValueOnce({ ok: true, data: { apiKey: 'k', deviceMarker: 'dev-new', twoFactorSetupRequired: false } })
    const { container } = render(React.createElement(RegisterCompletePage))
    await waitFor(() => expect(authMocks.authRequest).toHaveBeenCalledWith('/api/auth/register/check?token=tok-valid'))
    expect(await screen.findByText('テスト社')).toBeTruthy()
    const pwInputs = container.querySelectorAll('input[autocomplete="new-password"]')
    expect(pwInputs.length).toBeGreaterThanOrEqual(2)
    fireEvent.change(pwInputs[0]!, { target: { value: 'Str0ngPass!2026' } })
    fireEvent.change(pwInputs[1]!, { target: { value: 'Str0ngPass!2026' } })
    fireEvent.click(screen.getByRole('button', { name: /登録|設定|作成/ }))
    await waitFor(() => expect(authMocks.authRequest).toHaveBeenCalledWith('/api/auth/register/complete', expect.objectContaining({ token: 'tok-valid' })))
    expect(authMocks.storeDeviceMarker).toHaveBeenCalled()
  })

  it('パスワード再設定はTurnstile付きで依頼し、token確認後にnew-passwordで更新する', async () => {
    authMocks.authRequest.mockResolvedValueOnce({ ok: true, data: { sent: true } })
    render(React.createElement(PasswordForgotPage))
    fireEvent.change(screen.getByLabelText(/メールアドレス/), { target: { value: 'forgot@example.com' } })
    fireEvent.click(screen.getByTestId('turnstile-verify'))
    fireEvent.click(screen.getByRole('button', { name: /送る|送信/ }))
    await waitFor(() => expect(authMocks.authRequest).toHaveBeenCalledWith('/api/auth/password/forgot', expect.objectContaining({
      email: 'forgot@example.com',
      turnstileToken: 'ts-token-ok',
    })))
    cleanup()

    authMocks.authRequest
      .mockResolvedValueOnce({ ok: true, data: { email: 'forgot@example.com' } })
      .mockResolvedValueOnce({ ok: true, data: { email: 'forgot@example.com' } })
    const { container } = render(React.createElement(PasswordResetPage))
    await waitFor(() => expect(authMocks.authRequest).toHaveBeenCalledWith('/api/auth/password/reset/check?token=tok-valid'))
    const pwInputs = await waitFor(() => {
      const nodes = container.querySelectorAll('input[autocomplete="new-password"]')
      expect(nodes.length).toBeGreaterThanOrEqual(2)
      return nodes
    })
    fireEvent.change(pwInputs[0]!, { target: { value: 'NewPass!2026aa' } })
    fireEvent.change(pwInputs[1]!, { target: { value: 'NewPass!2026aa' } })
    fireEvent.click(screen.getByRole('button', { name: /設定|変更/ }))
    await waitFor(() => expect(authMocks.authRequest).toHaveBeenCalledWith('/api/auth/password/reset', expect.objectContaining({ token: 'tok-valid' })))
  })

  it('Turnstile鍵が無いときは申込・再設定の送信ボタンを無効にし、文書未公開時は案内とお問い合わせ先を出す', () => {
    authMocks.turnstileSiteKey = ''
    authMocks.legalLinks = { terms: '', privacy: '', commerce: '' }
    const { container } = render(React.createElement(RegisterPage))
    const submitBtn = container.querySelector('button[type="submit"]') as HTMLButtonElement
    expect(submitBtn.disabled).toBe(true)
    expect(document.body.textContent).toContain('文書のページはまだ公開されていません')
    expect(container.querySelector(`a[href="${CONTACT_URL}"]`)).not.toBeNull()
    cleanup()

    const forgot = render(React.createElement(PasswordForgotPage))
    const forgotBtn = forgot.container.querySelector('button[type="submit"]') as HTMLButtonElement
    expect(forgotBtn.disabled).toBe(true)
  })

  it('認証カードのお問い合わせリンクは別タブの外部公開窓口を向き、未公開規約はリンクにしない', () => {
    authMocks.legalLinks = { terms: '', privacy: 'https://musubo.jp/privacy/', commerce: '' }
    const { container } = render(React.createElement(AuthCard, { title: 'テスト', description: '説明' }, '本文'))
    const contactLink = container.querySelector(`a[href="${CONTACT_URL}"]`)
    expect(contactLink?.getAttribute('target')).toBe('_blank')
    expect(container.querySelector('a[href="/hq/support"]')).toBeNull()
    const termsSpan = Array.from(container.querySelectorAll('footer span')).find((el) => el.textContent === '利用規約')
    expect(termsSpan).toBeTruthy()
  })
})

describe('ログイン前のリンク先の既定', () => {
  it('環境変数が無くても規約・方針・表記・お問い合わせは musubo.jp の公開ページへ向く', () => {
    expect(LEGAL_LINKS.terms).toBe('https://musubo.jp/terms/')
    expect(LEGAL_LINKS.privacy).toBe('https://musubo.jp/privacy/')
    expect(LEGAL_LINKS.commerce).toBe('https://musubo.jp/legal/')
    expect(CONTACT_URL).toBe('https://musubo.jp/contact/')
    expect(LEGAL_LINKS.terms).not.toContain('nen-petfood.com')
    expect(CONTACT_URL).not.toContain('nen-petfood.com')
  })
})
