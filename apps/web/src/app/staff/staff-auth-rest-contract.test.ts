// @vitest-environment happy-dom
import React from 'react'
import { join } from 'node:path'
import { readApiSource } from '../../../scripts/test-api-source.mjs'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  events: vi.fn(),
}))

vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', loading: false }),
}))
vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    api: {
      ...actual.api,
      audit: { ...actual.api.audit, events: mocks.events },
    },
  }
})

import LoginAudit from '@/components/staff/login-audit'
import { ApiError } from '@/lib/api'

const apiSource = readApiSource(join(__dirname, '../../lib/api.ts'), 'utf8')

beforeEach(() => {
  mocks.events.mockReset()
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('ログインユーザーのAPI契約と監査ログ取得失敗時の振る舞い', () => {
  it('存在しないAPIキー再発行の口を公開しない', () => {
    expect(apiSource).not.toContain('regenerateKey:')
    expect(apiSource).not.toContain('/regenerate-key')
  })

  it('監査APIが失敗応答や403を返したら行を残さず理由を表示する', async () => {
    mocks.events.mockResolvedValueOnce({ success: false, error: '監査ログを取得できませんでした' })
    render(React.createElement(LoginAudit))
    expect(await screen.findByText(/監査ログを取得できませんでした|読み込めませんでした/)).toBeTruthy()
    cleanup()

    mocks.events.mockRejectedValueOnce(new ApiError(403, 'forbidden'))
    render(React.createElement(LoginAudit))
    await waitFor(() => expect(mocks.events).toHaveBeenCalledTimes(2))
    expect(await screen.findByText(/権限がありません|見られません/)).toBeTruthy()
  })
})
