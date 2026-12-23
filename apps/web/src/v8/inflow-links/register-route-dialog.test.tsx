// @vitest-environment happy-dom
/* 未登録の流入を登録する窓。登録ずみの経路の変更は detail-form.test.tsx が見る。 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Tag, TrafficPool } from '@line-crm/shared'
import { ApiError } from '@/lib/api'
import RegisterRouteDialog from './register-route-dialog'

const net = vi.hoisted(() => ({ create: vi.fn(), listAccounts: vi.fn(), saved: vi.fn() }))
vi.mock('@/lib/api', async original => {
  const real = await original<typeof import('@/lib/api')>()
  return { ...real, api: { ...real.api, entryRoutes: { ...real.api.entryRoutes, create: net.create }, pools: { ...real.api.pools, listAccounts: net.listAccounts } } }
})
vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
beforeEach(() => {
  // 選ぶ窓が読むフォルダなど、差し替えていない口は空で返す。
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ success: true, data: [] }), { headers: { 'Content-Type': 'application/json' } }))
  net.create.mockResolvedValue({ success: true, data: { id: 'route-1' } })
  net.listAccounts.mockResolvedValue({ success: true, data: [] })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.resetAllMocks() })

const show = (props: { tags?: Tag[]; pools?: TrafficPool[]; initialRefCode?: string; surface?: 'inline' | 'dialog'; accountId?: string | null } = {}) => render(<>
  <RegisterRouteDialog surface={props.surface ?? 'inline'} pools={props.pools ?? []} scenarios={[]} templates={[]} tags={props.tags ?? []} existingGenres={[]}
    initialRefCode={props.initialRefCode} accountId={props.accountId === undefined ? 'account-a' : props.accountId} onClose={() => {}} onSaved={net.saved} />
  <a href="/events">イベントへ</a>
</>)
const type = (id: string, value: string) => fireEvent.change(document.getElementById(id)!, { target: { value } })
const create = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: '作る' })) })

it('所属の取得失敗を未所属と区別して表示する', async () => {
  net.listAccounts.mockRejectedValue(new Error('offline'))
  show({ pools: [{ id: 'p1', name: '見本', slug: 'main' } as TrafficPool] })
  expect(await screen.findByText(/所属を確認できませんでした/)).toBeTruthy()
  expect(screen.queryByText(/アカウント未所属/)).toBeNull()
})

it('流入元の作成では追加先と最初に送る内容を運用の言葉で案内する', async () => {
  show()
  expect(await screen.findByRole('heading', { name: '流入元を作る' })).toBeTruthy()
  expect(screen.getByLabelText('追加先のアカウントグループ')).toBeTruthy()
  expect(screen.getByLabelText('追加直後に送るテンプレート（任意）')).toBeTruthy()
  expect(screen.getByText('流入元の名前')).toBeTruthy()
  expect(document.body.textContent).not.toContain('ジャンル（協力会社')
})

it('流入があった識別子は変えられず、理由を欄に結ぶ', () => {
  show({ initialRefCode: 'mail-sign' })
  const field = document.getElementById('route-ref') as HTMLInputElement
  expect(field.value).toBe('mail-sign')
  expect(field.disabled).toBe(true)
  expect(document.getElementById(field.getAttribute('aria-describedby')!)?.textContent).toContain('変更できません')
})

it.each([409, 503])('HTTP %s でも同時編集の帯へ閉じ込めず、同じ所属で再試行できる', async status => {
  net.create.mockRejectedValueOnce(new ApiError(status, status === 409 ? 'この識別子は既に使われています' : undefined))
  show()
  type('route-name', '作る経路')
  type('route-ref', 'route1')
  await create()
  expect(net.create).toHaveBeenCalledWith(expect.objectContaining({ name: '作る経路', lineAccountId: 'account-a' }))
  expect(net.saved).not.toHaveBeenCalled()
  expect(document.body.textContent).toContain(status === 409 ? 'この識別子は既に使われています' : '保存できませんでした')
  expect(screen.queryByRole('button', { name: '違いを比べる' })).toBeNull()
  expect((document.getElementById('route-ref') as HTMLInputElement).disabled).toBe(false)
  await create()
  expect(net.saved).toHaveBeenCalledTimes(1)
})

it('LINEアカウントが決まっていなければ登録しない', async () => {
  show({ accountId: null, initialRefCode: 'mail-sign' })
  type('route-name', '作る経路')
  await create()
  expect(net.create).not.toHaveBeenCalled()
  expect(document.body.textContent).toContain('LINEアカウントを選んでください')
})

it('タグの選択と解除を、作る本文へ ID と null で送る', async () => {
  show({ tags: [{ id: 'tag-new', name: '次の自動タグ' }] as Tag[], initialRefCode: 'new-route' })
  type('route-name', '新しい経路')
  const field = screen.getByRole('button', { name: '自動付与タグ（任意）' })
  expect(field.closest('[data-entity-picker-field]')!.textContent).toContain('設定なし')
  fireEvent.click(field)
  const picker = await screen.findByRole('dialog', { name: 'タグを選ぶ' })
  fireEvent.click(within(picker).getByRole('radio', { name: '次の自動タグ' }))
  fireEvent.click(within(picker).getByRole('button', { name: '選択する' }))
  await create()
  expect(net.create.mock.calls[0][0]).toMatchObject({ tagId: 'tag-new', refCode: 'new-route', lineAccountId: 'account-a' })
  fireEvent.click(screen.getByRole('button', { name: '自動付与タグ（任意）を外す' }))
  await create()
  expect(net.create.mock.calls[1][0].tagId).toBeNull()
})

it('窓から移動する前に未保存の入力を確認する', async () => {
  show({ surface: 'dialog' })
  type('route-name', '下書き')
  fireEvent.click(screen.getByRole('link', { name: 'イベントへ', hidden: true }))
  expect(await screen.findByRole('dialog', { name: '保存していない変更があります' })).toBeTruthy()
})
