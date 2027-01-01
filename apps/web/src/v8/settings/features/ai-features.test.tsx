// @vitest-environment happy-dom
import React from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { ApiError } from '@/lib/api'
import { forgetSessionSnapshot, rememberSessionSnapshot } from '@/lib/session-snapshot'

const api = vi.hoisted(() => ({ get: vi.fn(), save: vi.fn() }))
vi.mock('@/lib/api/helpers/gap3', () => ({ accountAiFeaturesApi: api }))
vi.mock('@/components/step-up-prompt', async original => {
  const actual = await original<typeof import('@/components/step-up-prompt')>()
  return { ...actual, default: ({ request }: { request: { retry: (token: string) => Promise<void> } }) => <button onClick={() => void request.retry('verified')}>本人確認を完了</button> }
})
import AiFeatures from './ai-features'

const item = (feature: 'banner' | 'google_review', enabled = false, version = 0) => ({ feature, enabled, version, consentAt: null, consentBy: null, disclosureVersion: null })
beforeEach(() => { api.get.mockReset(); api.save.mockReset(); api.get.mockResolvedValue({ success: true, data: { items: [item('banner'), item('google_review')], disclosure: '入力内容がAI提供会社に送られます', disclosureVersion: 'v1' } }) })
afterEach(() => { cleanup(); forgetSessionSnapshot() })

it('オンには同意を求め、版と同意文の版を送る。オフにも最新の版を使う', async () => {
  api.save.mockResolvedValueOnce({ success: true, data: item('banner', true, 1) }).mockResolvedValueOnce({ success: true, data: item('banner', false, 2) })
  render(<AiFeatures accountId="a" canManage />)
  fireEvent.click(await screen.findByRole('switch', { name: 'バナー生成' }))
  expect(screen.getByText('2 件中 0 件オン')).toBeTruthy()
  const dialog = screen.getByRole('dialog')
  expect(within(dialog).getByText('入力内容がAI提供会社に送られます')).toBeTruthy()
  const confirm = within(dialog).getByRole('button', { name: '同意してオンにする' })
  expect(confirm.hasAttribute('disabled')).toBe(true)
  fireEvent.click(within(dialog).getByRole('checkbox', { name: '内容に同意します' }))
  fireEvent.click(confirm)
  await waitFor(() => expect(api.save).toHaveBeenCalledWith('a', 'banner', { enabled: true, expectedVersion: 0, consent: true, disclosureVersion: 'v1' }, undefined))
  await waitFor(() => expect(screen.getByRole('switch', { name: 'バナー生成' }).getAttribute('aria-checked')).toBe('true'))
  expect(screen.getByText('2 件中 1 件オン')).toBeTruthy()
  fireEvent.click(screen.getByRole('switch', { name: 'バナー生成' }))
  await waitFor(() => expect(api.save).toHaveBeenLastCalledWith('a', 'banner', { enabled: false, expectedVersion: 1 }, undefined))
})

it('本人確認を求められたら完了後に同じ内容と確認トークンで再試行する', async () => {
  api.save.mockRejectedValueOnce(new ApiError(428, '確認', 'STEP_UP_REQUIRED')).mockResolvedValueOnce({ success: true, data: item('banner', true, 1) })
  render(<AiFeatures accountId="a" canManage />)
  fireEvent.click(await screen.findByRole('switch', { name: 'バナー生成' }))
  fireEvent.click(screen.getByRole('checkbox', { name: '内容に同意します' }))
  fireEvent.click(screen.getByRole('button', { name: '同意してオンにする' }))
  fireEvent.click(await screen.findByRole('button', { name: '本人確認を完了' }))
  await waitFor(() => expect(api.save).toHaveBeenLastCalledWith('a', 'banner', { enabled: true, expectedVersion: 0, consent: true, disclosureVersion: 'v1' }, 'verified'))
})

it('権限のない人は状態を取得せず、操作をロックする', () => {
  render(<AiFeatures accountId="a" canManage={false} lockedReason="オーナーまたは管理者だけが変更できます" />)
  expect(api.get).not.toHaveBeenCalled()
  expect(screen.queryByText('状態を確認できません')).toBeNull()
  expect(screen.queryByText(/件中.*件オン/)).toBeNull()
  expect(screen.getAllByText('オーナーまたは管理者だけが変更できます').length).toBeGreaterThan(0)
  fireEvent.click(screen.getByRole('switch', { name: 'バナー生成' }))
  expect(api.save).not.toHaveBeenCalled()
})

it('保存失敗はオンと表示せず、読み直しを案内する', async () => {
  api.save.mockRejectedValueOnce(new Error('conflict'))
  render(<AiFeatures accountId="a" canManage />)
  fireEvent.click(await screen.findByRole('switch', { name: 'バナー生成' }))
  fireEvent.click(screen.getByRole('checkbox', { name: '内容に同意します' }))
  fireEvent.click(screen.getByRole('button', { name: '同意してオンにする' }))
  expect(await screen.findByText('AI の機能を保存できませんでした。設定を読み直してからお試しください。')).toBeTruthy()
  expect(within(screen.getByRole('dialog')).getByRole('button', { name: '読み直す' })).toBeTruthy()
  expect(screen.getByRole('switch', { name: 'バナー生成' }).getAttribute('aria-checked')).toBe('false')
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'キャンセル' }))
  fireEvent.click(screen.getByRole('button', { name: '保存せずに閉じる' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(screen.getByText('AI の機能を保存できませんでした。設定を読み直してからお試しください。')).toBeTruthy()
  expect(screen.getByRole('button', { name: '読み直す' })).toBeTruthy()
})


it.each(['read', 'write'] as const)('代理ログイン（%s）では変更できない', async mode => {
  rememberSessionSnapshot({ impersonation: { id: 'proxy', tenantId: 'tenant', mode, piiRevealed: false, startedAt: '' }, unfamiliarAt: null, stepUpMethod: 'none' })
  render(<AiFeatures accountId="a" canManage />)
  const toggle = await screen.findByRole('switch', { name: 'バナー生成' })
  expect(screen.getAllByText('代理ログイン中は変更できません。代理ログインを終了してから操作してください。').length).toBeGreaterThan(0)
  fireEvent.click(toggle)
  expect(api.save).not.toHaveBeenCalled()
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('競合は最新の設定に読み直し、同時変更を伝える', async () => {
  api.get.mockResolvedValueOnce({ success: true, data: { items: [item('banner'), item('google_review')], disclosure: '同意文', disclosureVersion: 'v1' } }).mockResolvedValueOnce({ success: true, data: { items: [item('banner', true, 2), item('google_review')], disclosure: '同意文', disclosureVersion: 'v1' } })
  api.save.mockRejectedValueOnce(new ApiError(409, 'conflict', 'version_conflict'))
  render(<AiFeatures accountId="a" canManage />)
  fireEvent.click(await screen.findByRole('switch', { name: 'バナー生成' }))
  fireEvent.click(screen.getByRole('checkbox', { name: '内容に同意します' }))
  fireEvent.click(screen.getByRole('button', { name: '同意してオンにする' }))
  expect(await screen.findByText('ほかの人が先に変更しました。最新の状態を表示しています。')).toBeTruthy()
  expect(api.get).toHaveBeenCalledTimes(2)
  expect(screen.getByRole('switch', { name: 'バナー生成' }).getAttribute('aria-checked')).toBe('true')
})

it('同意文が古ければ読み直して新しい文への再同意を求める', async () => {
  api.get.mockResolvedValueOnce({ success: true, data: { items: [item('banner'), item('google_review')], disclosure: '古い同意文', disclosureVersion: 'v1' } }).mockResolvedValueOnce({ success: true, data: { items: [item('banner'), item('google_review')], disclosure: '新しい同意文', disclosureVersion: 'v2' } })
  api.save.mockRejectedValueOnce(new ApiError(400, 'consent', 'ai_consent_required'))
  render(<AiFeatures accountId="a" canManage />)
  fireEvent.click(await screen.findByRole('switch', { name: 'バナー生成' }))
  fireEvent.click(screen.getByRole('checkbox', { name: '内容に同意します' }))
  fireEvent.click(screen.getByRole('button', { name: '同意してオンにする' }))
  expect(await screen.findByText('新しい同意文')).toBeTruthy()
  expect(screen.getByText('同意文が更新されました。内容を確認してもう一度同意してください。')).toBeTruthy()
  expect((screen.getByRole('checkbox', { name: '内容に同意します' }) as HTMLInputElement).checked).toBe(false)
  expect(within(screen.getByRole('dialog')).queryByRole('button', { name: '読み直す' })).toBeNull()
  expect(api.get).toHaveBeenCalledTimes(2)
  api.save.mockResolvedValueOnce({ success: true, data: item('banner', true, 1) })
  fireEvent.click(screen.getByRole('checkbox', { name: '内容に同意します' }))
  fireEvent.click(screen.getByRole('button', { name: '同意してオンにする' }))
  await waitFor(() => expect(api.save).toHaveBeenLastCalledWith('a', 'banner', { enabled: true, expectedVersion: 0, consent: true, disclosureVersion: 'v2' }, undefined))
})

it('同意文の更新後にキャンセルしたら、不要になった再同意の案内を閉じる', async () => {
  api.save.mockRejectedValueOnce(new ApiError(400, 'consent', 'ai_consent_required'))
  render(<AiFeatures accountId="a" canManage />)
  fireEvent.click(await screen.findByRole('switch', { name: 'バナー生成' }))
  fireEvent.click(screen.getByRole('checkbox', { name: '内容に同意します' }))
  fireEvent.click(screen.getByRole('button', { name: '同意してオンにする' }))
  expect(await screen.findByText('同意文が更新されました。内容を確認してもう一度同意してください。')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(screen.queryByText('同意文が更新されました。内容を確認してもう一度同意してください。')).toBeNull()
  expect(screen.queryByRole('button', { name: '読み直す' })).toBeNull()
})

it('権限エラーは読み直しではなく権限の不足を伝える', async () => {
  api.save.mockRejectedValueOnce(new ApiError(403, 'forbidden', 'forbidden'))
  render(<AiFeatures accountId="a" canManage />)
  fireEvent.click(await screen.findByRole('switch', { name: 'バナー生成' }))
  fireEvent.click(screen.getByRole('checkbox', { name: '内容に同意します' }))
  fireEvent.click(screen.getByRole('button', { name: '同意してオンにする' }))
  expect(await screen.findByText('AI の機能を変更する権限がありません。オーナーまたは管理者に依頼してください。')).toBeTruthy()
})

it('保存時に返った同意の理由を欄に表示し、再操作で消す', async () => {
  api.save.mockRejectedValueOnce({ status: 422, fields: { consent: '同意を確認してください' } })
  render(<AiFeatures accountId="a" canManage />)
  fireEvent.click(await screen.findByRole('switch', { name: 'バナー生成' }))
  const checkbox = screen.getByRole('checkbox', { name: '内容に同意します' })
  fireEvent.click(checkbox)
  fireEvent.click(screen.getByRole('button', { name: '同意してオンにする' }))
  expect(await screen.findByText('同意を確認してください')).toBeTruthy()
  expect(checkbox.getAttribute('aria-invalid')).toBe('true')
  fireEvent.click(checkbox)
  await waitFor(() => expect(screen.queryByText('同意を確認してください')).toBeNull())
})

it('スイッチの欄名で保存に失敗したとき、窓の中で失敗を知らせる', async () => {
  api.save.mockRejectedValueOnce({ status: 422, fields: { enabled: '設定を確認してください' } })
  render(<AiFeatures accountId="a" canManage />)
  fireEvent.click(await screen.findByRole('switch', { name: 'バナー生成' }))
  fireEvent.click(screen.getByRole('checkbox', { name: '内容に同意します' }))
  fireEvent.click(screen.getByRole('button', { name: '同意してオンにする' }))
  const dialog = screen.getByRole('dialog')
  expect(await within(dialog).findByText('AI の機能を保存できませんでした。設定を読み直してからお試しください。')).toBeTruthy()
  expect(screen.getByRole('switch', { name: 'Google口コミの返信案' }).getAttribute('aria-invalid')).not.toBe('true')
})

const alwaysOn = (feature: 'banner' | 'google_review') => ({ ...item(feature, true, 3), alwaysOn: true })

it('常にオンの項目は、オンのまま押せず理由を出し、同意の窓も保存も起こさない', async () => {
  api.get.mockResolvedValue({ success: true, data: { items: [alwaysOn('banner'), alwaysOn('google_review')], disclosure: '同意文', disclosureVersion: 'v1' } })
  render(<AiFeatures accountId="a" canManage />)
  expect(await screen.findByText('AI の機能は常にオンです。')).toBeTruthy()
  expect(screen.queryByText('切り替えるとすぐ保存されます。オンには同意と本人確認が必要です。')).toBeNull()
  const toggle = screen.getByRole('switch', { name: 'バナー生成' })
  expect(toggle.getAttribute('aria-checked')).toBe('true')
  expect(toggle.getAttribute('aria-disabled')).toBe('true')
  expect(screen.getAllByText('AI の機能は常にオンです').length).toBe(2)
  fireEvent.click(toggle)
  fireEvent.click(screen.getByRole('switch', { name: 'Google口コミの返信案' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(api.save).not.toHaveBeenCalled()
  expect(screen.getByText('2 件中 2 件オン')).toBeTruthy()
})

it('常にオンが一部だけなら説明文は今のまま、残りは同意の窓を開く', async () => {
  api.get.mockResolvedValue({ success: true, data: { items: [alwaysOn('banner'), { ...item('google_review'), alwaysOn: false }], disclosure: '同意文', disclosureVersion: 'v1' } })
  render(<AiFeatures accountId="a" canManage />)
  expect(await screen.findByText('切り替えるとすぐ保存されます。オンには同意と本人確認が必要です。')).toBeTruthy()
  const google = await screen.findByRole('switch', { name: 'Google口コミの返信案' })
  expect(google.getAttribute('aria-disabled')).toBeNull()
  fireEvent.click(google)
  expect(screen.getByRole('dialog')).toBeTruthy()
})

it('保存が常にオンで断られたら読み直してオンの表示に戻す', async () => {
  api.get.mockResolvedValueOnce({ success: true, data: { items: [item('banner'), item('google_review')], disclosure: '同意文', disclosureVersion: 'v1' } }).mockResolvedValueOnce({ success: true, data: { items: [alwaysOn('banner'), alwaysOn('google_review')], disclosure: '同意文', disclosureVersion: 'v1' } })
  api.save.mockRejectedValueOnce(new ApiError(409, 'always on', 'ai_always_on'))
  render(<AiFeatures accountId="a" canManage />)
  fireEvent.click(await screen.findByRole('switch', { name: 'バナー生成' }))
  fireEvent.click(screen.getByRole('checkbox', { name: '内容に同意します' }))
  fireEvent.click(screen.getByRole('button', { name: '同意してオンにする' }))
  await waitFor(() => expect(screen.getByRole('switch', { name: 'バナー生成' }).getAttribute('aria-checked')).toBe('true'))
  expect(api.get).toHaveBeenCalledTimes(2)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.queryByText('ほかの人が先に変更しました。最新の状態を表示しています。')).toBeNull()
  expect(screen.getByText('AI の機能は常にオンです。')).toBeTruthy()
})

it('AI の機能のカードも開いた余白を保ち、畳んだときだけ上下余白を外す印を付ける', async () => {
  api.get.mockResolvedValue({ success: true, data: { items: [item('banner'), item('google_review')], disclosure: '同意文', disclosureVersion: 'v1' } })
  render(<AiFeatures accountId="a" canManage />)
  const card = await screen.findByRole('region', { name: 'AI の機能' })
  expect(card.getAttribute('data-card-padding')).toBe('none')
  expect(card.hasAttribute('data-card-collapsed')).toBe(false)
  fireEvent.click(screen.getByRole('button', { name: 'AI の機能を畳む' }))
  expect(card.querySelector('ul')).toBeNull()
  expect(card.children).toHaveLength(1)
  expect(card.hasAttribute('data-card-collapsed')).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: 'AI の機能を開く' }))
  expect(card.querySelector('ul')).not.toBeNull()
  expect(card.hasAttribute('data-card-collapsed')).toBe(false)
})
