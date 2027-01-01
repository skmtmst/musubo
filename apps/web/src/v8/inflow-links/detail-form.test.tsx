// @vitest-environment happy-dom
/*
 * 友だち追加URLの詳細の入力カード。編集の窓が守っていた動き（必須・競合・失敗後の再試行・
 * 未保存の確認・選ぶ欄の選択と解除・権限）を、1回の保存で全部送る形のまま確かめる。
 */
import React, { act } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EntryRoute, Tag, TrafficPool } from '@line-crm/shared'
import { ApiError } from '@/lib/api'
import RouteSettingsForm from './detail-form'
import { firstMessageTemplates, type RouteCandidates } from './route-form'

const net = vi.hoisted(() => ({ update: vi.fn(), get: vi.fn(), available: vi.fn(), accounts: vi.fn(), changed: vi.fn(), lock: '' }))
vi.mock('@/lib/api', async original => {
  const real = await original<typeof import('@/lib/api')>()
  return { ...real, api: { ...real.api,
    entryRoutes: { ...real.api.entryRoutes, update: net.update, get: net.get, slugAvailability: net.available },
    pools: { ...real.api.pools, listAccounts: net.accounts },
  } }
})
vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/components/shared/use-permission-lock-reason', async original => ({
  ...await original<typeof import('@/components/shared/use-permission-lock-reason')>(),
  usePermissionLockReason: (allowed: boolean) => allowed ? undefined : net.lock,
}))

const route = {
  id: 'route-1', refCode: 'route1', urlSlug: 'shop-1', name: '元の名前', genre: 'SNS', poolId: null, tagId: null, scenarioId: null, introTemplateId: null,
  couponEnabled: false, couponAssetId: null, couponAudience: 'new_friends', runAccountFriendAddScenarios: true, redirectUrl: null,
  isActive: true, lineAccountId: 'account-a', createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-18T00:00:00Z',
} as EntryRoute
const none: RouteCandidates = { pools: [], scenarios: [], templates: [], tags: [] }
const LOCK = 'この画面を変える権限がありません。変えたい時はオーナーか管理者に頼んでください。'

/** 保存した経路を画面全体が受け取る所まで含めて動かす。 */
function Host({ initial = route, candidates = none, canEdit = true }: { initial?: EntryRoute; candidates?: Partial<RouteCandidates>; canEdit?: boolean }) {
  const [current, setCurrent] = React.useState(initial)
  return <>
    <RouteSettingsForm route={current} candidates={{ ...none, ...candidates }} candidatesStatus="ready" onRetryCandidates={() => {}}
      folderNames={['SNS', '店頭']} accountName="本店" canEdit={canEdit} onRouteChange={(next) => { net.changed(next); setCurrent(next) }} />
    <button type="button" onClick={() => setCurrent((value) => ({ ...value, isActive: false, updatedAt: '2026-10-19T09:00:00Z' }))}>受付を止めた後</button>
    <button type="button" onClick={() => setCurrent((value) => ({ ...value, name: 'ほかの人の名前', isActive: false, updatedAt: '2026-10-19T09:00:00Z' }))}>ほかの人も変えた後</button>
    <a href="/events">イベントへ</a>
  </>
}
const input = (id: string) => document.getElementById(id) as HTMLInputElement
const type = (id: string, value: string) => fireEvent.change(input(id), { target: { value } })
const saveButton = () => screen.getByRole('button', { name: '保存する' }) as HTMLButtonElement
const save = () => act(async () => { fireEvent.click(saveButton()) })

beforeEach(() => {
  // 選ぶ窓が読むフォルダなど、差し替えていない口は空で返す。
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ success: true, data: [] }), { headers: { 'Content-Type': 'application/json' } }))
  net.lock = LOCK
  for (const mock of [net.update, net.get, net.available, net.accounts, net.changed]) mock.mockReset()
  net.update.mockImplementation(async (_id: string, body: object) => ({ success: true, data: { ...route, ...body, updatedAt: '2026-10-20T00:00:00Z' } }))
  net.available.mockResolvedValue({ success: true, data: { available: true } })
  net.accounts.mockResolvedValue({ success: true, data: [] })
  window.history.replaceState(null, '', '/inflow-links/detail')
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers() })

describe('保存は1回で全部', () => {
  it('名前・末尾をまとめて1回で送り、開いた版を添える', async () => {
    render(<Host />)
    type('route-name', '新しい流入元')
    type('route-slug', 'new-shop')
    await save()
    expect(net.update).toHaveBeenCalledExactlyOnceWith('route-1', {
      name: '新しい流入元', genre: 'SNS', poolId: null, tagId: null, scenarioId: null, introTemplateId: null,
      couponEnabled: false, couponAssetId: null, couponAudience: 'new_friends', runAccountFriendAddScenarios: true,
      urlSlug: 'new-shop', expectedUpdatedAt: route.updatedAt,
    })
    expect(net.changed).toHaveBeenCalledWith(expect.objectContaining({ urlSlug: 'new-shop' }))
    // 保存した内容が次の基準になり、続けて新しい版で保存できる。
    type('route-name', 'もう一度')
    await save()
    expect(net.update.mock.calls[1][1]).toMatchObject({ name: 'もう一度', expectedUpdatedAt: '2026-10-20T00:00:00Z' })
    expect(net.update.mock.calls[1][1]).not.toHaveProperty('urlSlug')
  })

  it('フォルダは任意で、外すと未分類の null を送る', async () => {
    render(<Host />)
    expect(input('route-name').closest('[data-form-requirement]')?.getAttribute('data-form-requirement')).toBe('required')
    const folder = screen.getByRole('button', { name: 'フォルダ' })
    expect(folder.closest('[data-form-requirement]')?.getAttribute('data-form-requirement')).toBe('optional')
    fireEvent.click(folder)
    fireEvent.click(within(await screen.findByRole('option', { name: '未分類' })).getByRole('button'))
    await save()
    expect(net.update).toHaveBeenCalledWith('route-1', expect.objectContaining({ genre: null }))
  })

  it('最初のメッセージは選んだテンプレートの ID で送る', async () => {
    const templates = [{ id: 'tpl-1', name: 'ようこそ', messageType: 'text', messageContent: 'こんにちは' }]
    render(<Host candidates={{ templates }} />)
    fireEvent.click(screen.getByRole('button', { name: '最初のメッセージ' }))
    const picker = await screen.findByRole('dialog')
    fireEvent.click(within(picker).getByRole('radio', { name: 'ようこそ' }))
    fireEvent.click(within(picker).getByRole('button', { name: '選択する' }))
    await save()
    expect(net.update.mock.calls[0][1]).toMatchObject({ introTemplateId: 'tpl-1' })
  })

  it('選んでいるメッセージが候補に無くても、名前を出し、ほかの項目の保存で消さない', async () => {
    render(<Host initial={{ ...route, introTemplateId: 'old', introTemplateName: '前の案内' }} />)
    const box = screen.getByRole('button', { name: '最初のメッセージ' }).closest('[data-entity-picker-field]')!
    expect(box.textContent).toContain('前の案内')
    type('route-name', '新しい名前')
    await save()
    expect(net.update.mock.calls[0][1]).toMatchObject({ name: '新しい名前', introTemplateId: 'old' })
  })

  it('まだ公開していない物と質問は、最初のメッセージの候補に出さない', () => {
    const rows = [{ id: 'ok', publishedVersion: 2, question: null }, { id: 'draft', publishedVersion: 0, question: null }, { id: 'question', publishedVersion: 1, question: { text: '？' } }]
    expect(firstMessageTemplates(rows).map((row) => row.id)).toEqual(['ok'])
  })

  it('タグは「選択する」まで送らず、選択と解除を ID と null で送る', async () => {
    const tags = [{ id: 'tag-old', name: '今の自動タグ' }, { id: 'tag-new', name: '次の自動タグ' }] as Tag[]
    render(<Host initial={{ ...route, tagId: 'tag-old' }} candidates={{ tags }} />)
    const field = screen.getByRole('button', { name: '付けるタグ' })
    const box = field.closest('[data-entity-picker-field]')!
    expect(box.textContent).toContain('今の自動タグ')
    fireEvent.click(field)
    const picker = await screen.findByRole('dialog', { name: 'タグを選ぶ' })
    fireEvent.click(within(picker).getByRole('radio', { name: '次の自動タグ' }))
    expect(net.update).not.toHaveBeenCalled()
    fireEvent.click(within(picker).getByRole('button', { name: '選択する' }))
    await save()
    expect(net.update.mock.calls[0][1]).toMatchObject({ tagId: 'tag-new', expectedUpdatedAt: route.updatedAt })
    fireEvent.click(screen.getByRole('button', { name: '付けるタグを外す' }))
    expect(box.textContent).toContain('選ばない')
    await save()
    expect(net.update.mock.calls[1][1].tagId).toBeNull()
  })
})

describe('保存できない時は入力を残し、理由を欄の近くに出す', () => {
  it('名前が空なら送らず、欄に理由を出して焦点を移す', async () => {
    render(<Host />)
    type('route-name', '   ')
    await save()
    expect(input('route-name').getAttribute('aria-invalid')).toBe('true')
    expect(document.body.textContent).toContain('保存できません。')
    expect(document.activeElement).toBe(input('route-name'))
    expect(net.update).not.toHaveBeenCalled()
    type('route-name', '新しい流入元')
    await save()
    expect(net.update).toHaveBeenCalledTimes(1)
    expect(input('route-name').getAttribute('aria-invalid')).not.toBe('true')
  })

  it.each(['has space', 'スラッシュ/', '日本語'])('使えない文字の末尾「%s」は送らない', async slug => {
    render(<Host />)
    type('route-slug', slug)
    await save()
    expect(input('route-slug').getAttribute('aria-invalid')).toBe('true')
    expect(net.update).not.toHaveBeenCalled()
  })

  it('使用中だった末尾が空いたら、戻した時にエラーを消して保存できる', async () => {
    let taken = true
    net.available.mockImplementation(async (slug: string) => ({ success: true, data: slug === 'shop' && taken ? { available: false, reason: 'taken' } : { available: true } }))
    render(<Host />)
    type('route-slug', 'shop')
    await screen.findByText('この末尾はほかで使われています')
    taken = false
    type('route-slug', 'other')
    type('route-slug', 'shop')
    await waitFor(() => expect(net.available).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.queryByText('この末尾はほかで使われています')).toBeNull())
    await save()
    expect(net.update).toHaveBeenCalledExactlyOnceWith('route-1', expect.objectContaining({ urlSlug: 'shop' }))
  })

  it('末尾が使用中なら、書いている間にも欄へ出して保存しない', async () => {
    net.available.mockResolvedValue({ success: true, data: { available: false, reason: 'taken' } })
    render(<Host />)
    type('route-slug', 'used')
    expect(await screen.findByText('この末尾はほかで使われています')).toBeTruthy()
    await save()
    expect(net.update).not.toHaveBeenCalled()
    expect(input('route-slug').value).toBe('used')
  })

  it('保存の瞬間に取られた末尾も、同じ欄に出して入力を残す', async () => {
    net.update.mockRejectedValueOnce(new ApiError(409, 'taken', 'slug_taken'))
    render(<Host />)
    type('route-name', '残す名前')
    type('route-slug', 'raced')
    await save()
    const slug = input('route-slug')
    expect(slug.getAttribute('aria-invalid')).toBe('true')
    expect(slug.closest('[data-form-requirement]')?.textContent).toContain('この末尾はほかで使われています')
    expect([slug.value, input('route-name').value]).toEqual(['raced', '残す名前'])
    expect(screen.queryByRole('button', { name: '違いを比べる' })).toBeNull()
    type('route-slug', 'free')
    await save()
    expect(net.update).toHaveBeenLastCalledWith('route-1', expect.objectContaining({ urlSlug: 'free' }))
  })

  it.each([400, 403, 503])('HTTP %s では入力を残し、もう一度保存できる', async status => {
    net.update.mockRejectedValueOnce(new ApiError(status, status === 400 ? '名前を確認してください' : undefined))
    render(<Host />)
    type('route-name', '残す名前')
    await save()
    expect(net.changed).not.toHaveBeenCalled()
    expect(input('route-name').value).toBe('残す名前')
    expect(saveButton().disabled).toBe(false)
    expect(document.body.textContent).not.toContain('API error:')
    expect(document.body.textContent).toContain(status === 400 ? '名前を確認してください' : status === 403 ? '権限' : '保存できませんでした')
    await save()
    expect(net.changed).toHaveBeenCalledTimes(1)
  })

  it('保存中は二重に送らない', async () => {
    let finish!: (value: unknown) => void
    net.update.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    render(<Host />)
    type('route-name', '新しい名前')
    const button = saveButton()
    await act(async () => { fireEvent.click(button) })
    await act(async () => { fireEvent.click(button) })
    expect(net.update).toHaveBeenCalledTimes(1)
    await act(async () => finish({ success: true, data: { ...route, name: '新しい名前' } }))
    expect(saveButton().disabled).toBe(false)
  })

  it('何も届かない設定は、確かめてからでないと保存しない', async () => {
    render(<Host initial={{ ...route, runAccountFriendAddScenarios: false }} />)
    await save()
    expect(net.update).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'それでも保存する' })) })
    expect(net.update).toHaveBeenCalledTimes(1)
  })
})

describe('ほかの人の保存とぶつかった時', () => {
  it('入力を残して比べ、読み込んだ後は新しい版で保存する', async () => {
    net.update.mockRejectedValueOnce(new ApiError(409, 'conflict', 'VERSION_CONFLICT'))
    net.get.mockResolvedValue({ success: true, data: { ...route, tagId: 'tag-missing', name: 'ほかの人の名前', updatedAt: '2026-10-19T00:00:00Z' } })
    render(<Host />)
    type('route-name', '自分の下書き')
    await save()
    expect(input('route-name').value).toBe('自分の下書き')
    expect(saveButton().disabled).toBe(true)
    expect(saveButton().title).toContain('読み込んでから保存')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '違いを比べる' })) })
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('下書き 自分の下書き ／ 最新 ほかの人の名前')
    expect(dialog.textContent).toContain('選択済み（名前を読み込めませんでした）')
    expect(dialog.textContent).not.toContain('クーポン')
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '最新を読み込んで続ける' })) })
    expect(input('route-name').value).toBe('ほかの人の名前')
    await save()
    expect(net.update).toHaveBeenLastCalledWith('route-1', expect.objectContaining({ expectedUpdatedAt: '2026-10-19T00:00:00Z' }))
  })

  it('最新を読み込めなければ、入力を残して知らせる', async () => {
    net.update.mockRejectedValueOnce(new ApiError(409, 'conflict', 'VERSION_CONFLICT'))
    net.get.mockRejectedValue(new Error('offline'))
    render(<Host />)
    type('route-name', '自分の下書き')
    await save()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '最新を読み込んで続ける' })) })
    expect(document.body.textContent).toContain('最新の内容を読み込めませんでした')
    expect(input('route-name').value).toBe('自分の下書き')
  })

  it('自分が受付を止めただけなら、書きかけのまま新しい版で保存できる', async () => {
    render(<Host />)
    type('route-name', '書きかけ')
    fireEvent.click(screen.getByRole('button', { name: '受付を止めた後' }))
    expect(input('route-name').value).toBe('書きかけ')
    await save()
    expect(net.update.mock.calls[0][1]).toMatchObject({ name: '書きかけ', expectedUpdatedAt: '2026-10-19T09:00:00Z' })
  })

  it('書きかけが無ければ、ほかの人の変更をそのまま欄に出し、新しい版で保存する', async () => {
    render(<Host />)
    fireEvent.click(screen.getByRole('button', { name: 'ほかの人も変えた後' }))
    expect(input('route-name').value).toBe('ほかの人の名前')
    type('route-name', '次の名前')
    await save()
    expect(net.update.mock.calls[0][1]).toMatchObject({ name: '次の名前', expectedUpdatedAt: '2026-10-19T09:00:00Z' })
  })

  it('受付を止めた応答にほかの人の変更が混ざっていたら、古い版で送って競合にする', async () => {
    render(<Host />)
    type('route-name', '書きかけ')
    fireEvent.click(screen.getByRole('button', { name: 'ほかの人も変えた後' }))
    await save()
    expect(net.update.mock.calls[0][1]).toMatchObject({ expectedUpdatedAt: route.updatedAt })
  })
})

describe('離れる時と権限', () => {
  it('書きかけのまま移る前に確かめ、変えていなければ確かめない', async () => {
    render(<Host />)
    type('route-name', '下書き')
    fireEvent.click(screen.getByRole('link', { name: 'キャンセル' }))
    expect(await screen.findByRole('dialog', { name: '保存していない変更があります' })).toBeTruthy()
    cleanup()
    render(<Host />)
    const link = screen.getByRole('link', { name: 'イベントへ' })
    link.addEventListener('click', event => event.preventDefault())
    fireEvent.click(link)
    expect(screen.queryByRole('dialog', { name: '保存していない変更があります' })).toBeNull()
  })

  it('閲覧だけの人には中身を見せ、変える欄と保存は使わせない', async () => {
    render(<Host canEdit={false} candidates={{ tags: [{ id: 'tag-old', name: '今の自動タグ' }] as Tag[] }} initial={{ ...route, tagId: 'tag-old' }} />)
    expect(input('route-name').value).toBe('元の名前')
    expect(document.body.textContent).toContain('今の自動タグ')
    for (const id of ['route-name', 'route-slug']) expect(input(id).disabled || input(id).readOnly || input(id).getAttribute('aria-disabled') === 'true').toBe(true)
    expect(saveButton().getAttribute('aria-disabled') === 'true' || saveButton().disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '付けるタグ' }))
    expect(screen.queryByRole('dialog', { name: 'タグを選ぶ' })).toBeNull()
    await save()
    expect(net.update).not.toHaveBeenCalled()
  })

  it('グループの所属を読めない時は、未所属と区別する', async () => {
    net.accounts.mockRejectedValue(new Error('offline'))
    render(<Host candidates={{ pools: [{ id: 'p1', name: '見本', slug: 'main' } as TrafficPool] }} />)
    await waitFor(() => expect(document.body.textContent).toContain('所属を確認できませんでした'))
    expect(document.body.textContent).not.toContain('アカウント未所属')
  })
})

describe('追加先のアカウントグループの欄は候補の読み込みの状態を分けて出す', () => {
  const pooled = { ...route, poolId: 'pool-gone' } as EntryRoute
  const main = { id: 'pool-main', name: '既定', slug: 'main' } as TrafficPool
  const field = () => document.getElementById('route-pool')!.closest('[data-entity-picker-field]') as HTMLElement
  const show = (status: 'loading' | 'ready' | 'error', pools: TrafficPool[]) => render(<RouteSettingsForm route={pooled} candidates={{ ...none, pools }} candidatesStatus={status} onRetryCandidates={() => {}}
    folderNames={['SNS']} accountName="本店" canEdit onRouteChange={() => {}} />)
  it('読み込み中は選んでいるグループを赤くせず読み込み中と出す', () => {
    show('loading', [])
    expect(field().textContent).toContain('読み込み中')
    expect(document.getElementById('route-pool')!.getAttribute('aria-invalid')).toBeNull()
  })
  it('読み込めなかった時は読み込めなかったと出し、選べない扱いにしない', () => {
    show('error', [])
    expect(field().textContent).toContain('読み込めませんでした')
    expect(document.getElementById('route-pool')!.getAttribute('aria-invalid')).toBeNull()
  })
  it('選んでいたグループが無くなった時は、今は選べないと赤く出し、値を消さない', () => {
    show('ready', [main])
    expect(field().textContent).toContain('今は選べません')
    expect(document.getElementById('route-pool')!.getAttribute('aria-invalid')).toBe('true')
    expect(net.changed).not.toHaveBeenCalled()
  })
})
