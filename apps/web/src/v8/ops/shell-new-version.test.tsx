// @vitest-environment happy-dom
/* 運営コンソールの外枠にも、店・統括と同じ新しいバージョンの案内が出る。 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import type { OpsMe } from '@/lib/api'
vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/lib/logout', () => ({ logoutAndGoToLogin: vi.fn(async () => {}) }))
import OpsShellV8 from './shell'
import { NewVersionProvider } from '@/components/shell/new-version-notice'

const me = { id: 'ops-1', name: '運営担当', email: null, readOnly: false, totpEnabled: true, lineLinked: false, legacy: false, impersonation: null } as OpsMe
const props = { me, meError: '', onRetryMe: () => {}, pathname: '/ops/members', children: <p>中身</p> }
const published = (commit: string) => vi.fn(async () => new Response(JSON.stringify({ git_commit: commit }), { status: 200 }))

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.unstubAllEnvs() })

describe('運営コンソールの新しいバージョンの案内', () => {
  it('公開中の版が開いた時と違えば、本文の上に案内と［読み込み直す］を出す', async () => {
    vi.stubEnv('APP_COMMIT_SHA_FULL', 'a'.repeat(40))
    const fetchMock = published('b'.repeat(40))
    vi.stubGlobal('fetch', fetchMock)
    const { container } = render(<NewVersionProvider><OpsShellV8 {...props} /></NewVersionProvider>)
    await waitFor(() => expect(screen.getByText('新しいバージョンがあります')).toBeTruthy())
    expect(screen.getByText('画面を読み込み直してください。')).toBeTruthy()
    expect(fetchMock).toHaveBeenCalledWith('/version.json', expect.objectContaining({ cache: 'no-store' }))
    const notice = container.querySelector('[data-new-version-notice]')!
    expect(notice.closest('#ops-main')).not.toBeNull()
    expect(screen.getByRole('button', { name: '読み込み直す' })).toBeTruthy()
  })

  it('同じ版なら出さない', async () => {
    vi.stubEnv('APP_COMMIT_SHA_FULL', 'a'.repeat(40))
    const fetchMock = published('a'.repeat(40))
    vi.stubGlobal('fetch', fetchMock)
    const { container } = render(<NewVersionProvider><OpsShellV8 {...props} /></NewVersionProvider>)
    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    await Promise.resolve()
    expect(container.querySelector('[data-new-version-notice]')).toBeNull()
  })
})
