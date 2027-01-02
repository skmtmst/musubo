// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { readStaffIdentity, forgetStaffIdentity } from '@/lib/staff-identity-state'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { rememberSessionSnapshot, forgetSessionSnapshot } from '@/lib/session-snapshot'
import { ApiError } from '@/lib/api'
const net = vi.hoisted(() => ({ identity: vi.fn(), get: vi.fn(), subscribe: vi.fn(), unsubscribe: vi.fn(), savePreferences: vi.fn(), test: vi.fn(), register: vi.fn(), availability: 'ready', current: null as string | null }))
vi.mock('@/lib/api/helpers/gap2', () => ({ operatorPushApi: net }))
vi.mock('@/lib/staff-role', async original => ({ ...await original<typeof import('@/lib/staff-role')>(), useStaffIdentity: () => readStaffIdentity(), loadStaffIdentity: net.identity }))
vi.mock('./browser', () => ({ browserAvailability: () => net.availability, registerDevice: net.register, currentDevice: () => net.current, rememberDevice: (_staff: string, id: string | null) => { net.current = id }, releaseBrowserDevice: vi.fn() }))
import PushSettings from './settings'
import { usePushSettings } from './use-push-settings'
const data = (configured = true) => ({ success: true, data: { configured, vapidPublicKey: null, subscriptions: [] as { id: string; user_agent_label: string; revoked_at: string | null }[], preferences: { kinds_json: '["new_inquiry","assigned_reply"]', quiet_start: '22:00', quiet_end: '08:00', quiet_allow_critical: 0, version: 2 } } })
beforeEach(() => {
  verifiedStaffRole('owner'); rememberSessionSnapshot({ impersonation: null, unfamiliarAt: null, stepUpMethod: 'none' })
  net.get.mockResolvedValue(data()); net.register.mockResolvedValue({ id: 'device-1', user_agent_label: 'PC のブラウザ' }); net.test.mockResolvedValue({ success: true, data: { sent: 1, failed: 0 } }); net.unsubscribe.mockResolvedValue({ success: true }); net.savePreferences.mockResolvedValue({ success: true, data: { version: 3 } }); net.availability = 'ready'; net.current = null
})
afterEach(() => { cleanup(); forgetStaffIdentity(); forgetSessionSnapshot(); vi.clearAllMocks() })
function changeQuietStart(value: string) {
  const input = screen.getByLabelText('開始')
  act(() => input.focus())
  expect(document.activeElement).toBe(input)
  fireEvent.change(input, { target: { value } })
  act(() => input.blur())
}
async function open() { render(<PushSettings />); fireEvent.click(screen.getByRole('button', { name: '通知の受け取り方' })); await screen.findByText('受け取るお知らせ') }
test('鍵なしは利用不可の案内で、登録もテストも始めない', async () => {
  net.get.mockResolvedValue(data(false)); await open()
  expect(screen.getByText(/この環境ではまだ使えません/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'この端末で受け取る' })); fireEvent.click(screen.getByRole('button', { name: '試しに送る' }))
  expect(net.register).not.toHaveBeenCalled(); expect(net.test).not.toHaveBeenCalled(); expect(screen.queryByRole('alert')).toBeNull()
})
test.each(['ios-install', 'denied', 'unsupported'])('%sの案内と登録不可', async state => {
  net.availability = state; await open()
  if (state === 'ios-install') expect(screen.getByText(/共有ボタン/)).toBeTruthy()
  if (state === 'denied') expect(screen.getByText(/ブラウザの設定で通知を許可/)).toBeTruthy()
  if (state === 'unsupported') expect(screen.getByText(/このブラウザでは受け取れません/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'この端末で受け取る' })); expect(net.register).not.toHaveBeenCalled()
})
test('二重押しで登録を一回にする', async () => {
  let resolve!: (value: { id: string; user_agent_label: string }) => void
  net.register.mockReturnValue(new Promise(r => { resolve = r })); await open()
  const button = screen.getByRole('button', { name: 'この端末で受け取る' }); fireEvent.click(button); fireEvent.click(button)
  expect(net.register).toHaveBeenCalledOnce()
  await act(async () => resolve({ id: 'd', user_agent_label: 'PC' }))
  await screen.findByText('この端末で受け取っています')
})
test('静かな時間と通知種類を保存し版を更新する', async () => {
  await open(); changeQuietStart('21:00'); fireEvent.click(screen.getByLabelText('新しい問い合わせ'))
  fireEvent.click(screen.getByRole('button', { name: '保存する' }))
  await waitFor(() => expect(net.savePreferences).toHaveBeenCalledWith({ kinds: ['assigned_reply'], quietStart: '21:00', quietEnd: '08:00', quietAllowCritical: false, expectedVersion: 2 }))
  await screen.findByText('通知の受け取り方を保存しました。')
})
test('競合は入力を残し、最新版を読むまで再保存を止める', async () => {
  net.savePreferences.mockRejectedValue(new ApiError(409, '設定が変わりました', 'version_conflict'))
  await open(); changeQuietStart('20:00'); fireEvent.click(screen.getByRole('button', { name: '保存する' }))
  await screen.findByRole('button', { name: '最新を読み直す' }); expect((screen.getByLabelText('開始') as HTMLInputElement).value).toBe('20 : 00')
  fireEvent.click(screen.getByRole('button', { name: '保存する' })); expect(net.savePreferences).toHaveBeenCalledOnce()
})
test('閲覧のみは灰色と理由を示し書き込まない', async () => {
  verifiedStaffRole('viewer'); await open()
  const save = screen.getByRole('button', { name: '保存する' }); expect(save.getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(save); fireEvent.click(screen.getByRole('button', { name: 'この端末で受け取る' })); expect(net.savePreferences).not.toHaveBeenCalled(); expect(net.register).not.toHaveBeenCalled()
})
test.each(['read', 'write'] as const)('代理%sは登録を始めない', async mode => {
  rememberSessionSnapshot({ impersonation: { id: 'proxy', tenantId: 't', mode, piiRevealed: false, startedAt: '' }, unfamiliarAt: null, stepUpMethod: 'none' })
  await open(); fireEvent.click(screen.getByRole('button', { name: 'この端末で受け取る' })); expect(net.register).not.toHaveBeenCalled()
})
test('読み込み失敗から再読み込みできる', async () => {
  net.get.mockRejectedValueOnce(new Error('network')); render(<PushSettings />); fireEvent.click(screen.getByRole('button', { name: '通知の受け取り方' }))
  fireEvent.click(await screen.findByRole('button', { name: /もう一度/ })); await screen.findByText('受け取るお知らせ')
})
test('この端末を外すと一覧から外れ再登録できる', async () => {
  const response = data(); response.data.subscriptions = [{ id: 'd', user_agent_label: 'PC', revoked_at: null }]; net.get.mockResolvedValue(response); net.current = 'd'
  await open(); await screen.findByText('この端末で受け取っています')
  fireEvent.click(screen.getByRole('button', { name: 'PCを外す' })); await waitFor(() => expect(net.unsubscribe).toHaveBeenCalledWith('d'))
  await screen.findByRole('button', { name: 'この端末で受け取る' }); expect(net.current).toBeNull()
})
test('テストはモックだけに送り送達なしを成功にしない', async () => {
  const response = data(); response.data.subscriptions = [{ id: 'd', user_agent_label: 'PC', revoked_at: null }]; net.get.mockResolvedValue(response)
  net.test.mockResolvedValue({ success: true, data: { sent: 0, failed: 1 } }); await open()
  fireEvent.click(screen.getByRole('button', { name: '試しに送る' })); await screen.findByText('送れる端末がありません。端末を登録し直してください。'); expect(net.test).toHaveBeenCalledOnce()
})
test('静かな時間を空にしたら送信せず理由を示す', async () => {
  await open(); changeQuietStart(''); fireEvent.click(screen.getByRole('button', { name: '保存する' }))
  await screen.findByText(/静かな時間の開始と終了を入力/); expect(net.savePreferences).not.toHaveBeenCalled()
})
test('保存前に権限が失われたら古いボタンでも送信しない', async () => {
  await open(); changeQuietStart('21:00')
  const save = screen.getByRole('button', { name: '保存する' }); act(() => { verifiedStaffRole('viewer') }); fireEvent.click(save); expect(net.savePreferences).not.toHaveBeenCalled()
})
test('未保存の入力を閉じる前に確認する', async () => {
  await open(); changeQuietStart('21:00')
  expect((screen.getByLabelText('開始') as HTMLInputElement).value).toBe('21 : 00')
  expect((screen.getByRole('button', { name: '保存する' }) as HTMLButtonElement).disabled).toBe(false)
  fireEvent.click(screen.getAllByRole('button', { name: '閉じる' }).at(-1)!)
  await screen.findByText('保存していない変更があります'); fireEvent.click(screen.getByRole('button', { name: '編集を続ける' })); expect((screen.getByLabelText('開始') as HTMLInputElement).value).toBe('21 : 00')
})

test('再描画前の同期連打も登録を一回にする', async () => {
  let complete!: (value: {id:string;user_agent_label:string}) => void
  net.register.mockReturnValue(new Promise(resolve => { complete = resolve }))
  const {result} = renderHook(() => usePushSettings(true))
  await waitFor(() => expect(result.current.status).toBe('ready'))
  act(() => { void result.current.receive(); void result.current.receive() })
  expect(net.register).toHaveBeenCalledOnce()
  await act(async () => complete({id:'once',user_agent_label:'PC'}))
})
test.each(['read','write'] as const)('代理%sは切替でなく代理ログインの終了を案内する', async mode => {
  rememberSessionSnapshot({impersonation:{id:'proxy',tenantId:'t',mode,piiRevealed:false,startedAt:''},unfamiliarAt:null,stepUpMethod:'none'})
  await open(); expect(screen.getAllByText('代理ログイン中は通知の設定を変更できません。代理ログインを終了してから操作してください。').length).toBeGreaterThan(0)
  expect(screen.queryByText(/書き込みに切り替え/)).toBeNull()
})
test('iPhoneの追加はmanifestがある電話の画面から行う', async () => {
  net.availability='ios-install';await open();expect(screen.getByRole('link',{name:'電話の画面を開く'}).getAttribute('href')).toBe('/m')
  expect(screen.getByText(/「もっと」→「通知の受け取り方」/)).toBeTruthy()
})
test('購読の409を設定の保存競合にしない', async () => {
  net.register.mockRejectedValue(new ApiError(409,'端末を登録できません','subscription_unavailable'));await open()
  fireEvent.click(screen.getByRole('button',{name:'この端末で受け取る'}));await screen.findByRole('alert');expect(screen.queryByRole('button',{name:'最新を読み直す'})).toBeNull()
})
test('本人を取得できなくても読み込み中で止まらず再試行できる', async () => {
  forgetStaffIdentity();net.identity.mockRejectedValue(new Error('network'))
  render(<PushSettings/>);fireEvent.click(screen.getByRole('button',{name:'通知の受け取り方'}))
  await screen.findByText('本人を確認できませんでした');fireEvent.click(screen.getByRole('button',{name:/もう一度/}));await waitFor(()=>expect(net.identity).toHaveBeenCalledOnce());await screen.findByText('本人を確認できませんでした');expect(net.get).not.toHaveBeenCalled()
})
