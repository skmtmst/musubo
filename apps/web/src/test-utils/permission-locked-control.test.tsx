// @vitest-environment happy-dom
import React from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import Button from '@/components/shared/button'
import { api } from '@/lib/api'
import { expectPermissionLocked } from './permission-locked-control'

beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true) })

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
const control = () => {
  render(<Button lockedReason="閲覧のみのため変更できません。">変更する</Button>)
  return screen.getByRole('button', { name: '変更する' })
}
test('APIもfetchも監視されていない試験を拒否する', async () => {
  vi.stubGlobal('fetch', async () => new Response())
  await expect(expectPermissionLocked(control())).rejects.toThrow(/mock/)
})
test('fetchが監視されていれば実行できる', async () => {
  vi.stubGlobal('fetch', vi.fn())
  await expectPermissionLocked(control())
})
test('APIの書込が監視されていれば実行できる', async () => {
  vi.stubGlobal('fetch', async () => new Response())
  vi.spyOn(api.staff, 'update').mockResolvedValue({ success: true } as never)
  await expectPermissionLocked(control())
})
test('実際の書込を検出する', async () => {
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  render(<Button lockedReason="閲覧のみ" onFocus={() => void fetch('/write', { method: 'POST' })}>壊れた操作</Button>)
  await expect(expectPermissionLocked(screen.getByRole('button', { name: '壊れた操作' }))).rejects.toThrow()
})
