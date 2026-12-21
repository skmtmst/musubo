// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { api } from './api'
import { EMPTY_REFERENCES } from './template-references'
import { useInsertReferences } from './use-insert-token-names'

vi.hoisted(() => { process.env.NEXT_PUBLIC_API_URL ||= 'http://worker.test' })

afterEach(() => { cleanup(); vi.restoreAllMocks() })

it.each(['fields', 'vars'] as const)('片方の通信拒否と%sの同期失敗が重なっても、未処理の拒否を残さず失敗状態へ戻す', async synchronous => {
  const fields = vi.spyOn(api.friendFields, 'list')
  const vars = vi.spyOn(api.commonVars, 'list')
  const failSynchronously = () => { throw new Error('通信を開始できませんでした') }
  if (synchronous === 'fields') {
    fields.mockImplementation(failSynchronously)
    vars.mockRejectedValue(new Error('通信失敗'))
  } else {
    fields.mockRejectedValue(new Error('通信失敗'))
    vars.mockImplementation(failSynchronously)
  }

  const { result } = renderHook(() => useInsertReferences('account-a'))
  await waitFor(() => expect(result.current.state).toBe('failed'))
  expect(result.current.references).toEqual(EMPTY_REFERENCES)
  expect(fields).toHaveBeenCalledTimes(1)
  expect(vars).toHaveBeenCalledTimes(1)
  // Vitestが未処理の拒否を受け取るタイミングまで待つ。
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
})
