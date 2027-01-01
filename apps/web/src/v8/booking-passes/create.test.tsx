import { ApiError } from '@/lib/api'
import { getPageAction } from '@/test-utils/page-action'
// @vitest-environment happy-dom
/*
 * 回数券・月謝を作る（B2-2）：入力の確かめ・下書き保存・作る（販売を始める）・店頭会計・180日上限・特商法表記とLINE販売印・閲覧のみ。
 */
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  save: vi.fn(),
  start: vi.fn(),
  disclosure: vi.fn(),
  saveDisclosure: vi.fn(),
}))
const rtApi = vi.hoisted(() => ({
  listStores: vi.fn(),
}))
const env = vi.hoisted(() => ({ role: 'owner' as string | null, push: vi.fn(), search: '' }))
vi.mock('@/lib/api/helpers/gap3', () => ({ bookingPassPlansApi: api }))
vi.mock('@/lib/restaurant-test-api', () => ({ restaurantTestApi: rtApi }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: env.push, replace: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/booking/passes/new',
  useSearchParams: () => new URLSearchParams(env.search),
}))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'a', loading: false }) }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/staff-role', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/staff-role')>()), useStaffRole: () => env.role }))
vi.mock('@/components/shared/entity-remote-field', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/staff-role')>()),
  ...(await importOriginal<typeof import('@/components/shared/entity-remote-field')>()),
  loadEntityCandidates: async () => [{ id: 'm1', name: 'ヨガ（初級）' }, { id: 'm2', name: '朝ヨガ' }],
}))

const { default: PassCreateV8 } = await import('./create')

const PLAN = {
  id: 'p-new',
  kind: 'ticket',
  targetKind: 'booking',
  storeId: null,
  lineSalesEnabled: false,
  name: 'ヨガ 10 回券',
  price: 15000,
  count: 10,
  monthlyLimit: null,
  validDays: 180,
  menuIds: [],
  allowWithoutPass: true,
  status: 'draft',
  version: 1,
}

const SAVED_DISCLOSURE = {
  line_account_id: 'a',
  seller_name: '株式会社見本フーズ',
  responsible_name: '見本 太郎',
  address: '東京都渋谷区見本1-2-3',
  phone: '03-0000-0000',
  email: 'info@example.test',
  refund_policy: '未使用（0回利用）に限り店頭で返金を承ります。',
  version: 1,
  updated_at: '2026-12-28T10:00:00.000Z',
}

beforeEach(() => {
  env.role = 'owner'; env.search = ''
  api.create.mockResolvedValue({ success: true, data: PLAN })
  api.save.mockResolvedValue({ success: true, data: { ...PLAN, version: 2 } })
  api.start.mockResolvedValue({ success: true, data: { status: 'on_sale', version: 2 } })
  api.list.mockResolvedValue({ success: true, data: { items: [PLAN], total: 1, summary: {} } })
  api.disclosure.mockResolvedValue({ success: true, data: null })
  api.saveDisclosure.mockResolvedValue({ success: true, data: SAVED_DISCLOSURE })
  rtApi.listStores.mockResolvedValue({
    success: true,
    data: {
      organization: null,
      stores: [
        { id: 'store-1', line_account_id: 'a', name: 'ビストロ 見本 本店', code: 'MAIN', status: 'active' },
        { id: 'store-2', line_account_id: 'a', name: 'ビストロ 見本 離れ', code: 'ANNEX', status: 'active' },
      ],
    },
  })
})
afterEach(() => { cleanup(); vi.clearAllMocks() })

const fill = (name: string, price: string) => {
  fireEvent.change(screen.getByLabelText('名前'), { target: { value: name } })
  fireEvent.change(screen.getByLabelText('値段'), { target: { value: price } })
}

describe('回数券・月謝を作る', () => {
  it('名前と値段が空なら、欄の下に理由を出して送らない', async () => {
    render(<PassCreateV8 />)
    await screen.findByLabelText('名前')
    await act(async () => { fireEvent.click(getPageAction({ name: '下書き保存' })) })
    expect(await screen.findByText('名前を入れてください。')).toBeTruthy()
    expect(screen.getByText('0 以上の整数（円）を入れてください。')).toBeTruthy()
    expect(api.create).not.toHaveBeenCalled()
    expect(screen.getByText(/保存できません。/)).toBeTruthy()
    expect(screen.getByLabelText('名前').getAttribute('aria-invalid')).toBe('true')
  })

  it('入力すると該当欄のエラーを消しほかの欄を保つ', async () => {
    render(<PassCreateV8 />)
    await screen.findByLabelText('名前')
    await act(async () => { fireEvent.click(getPageAction({ name: '下書き保存' })) })
    expect(await screen.findByText('名前を入れてください。')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('名前'), { target: { value: '回数券' } })
    expect(screen.queryByText('名前を入れてください。')).toBeNull()
    expect(screen.getByText('0 以上の整数（円）を入れてください。')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('値段'), { target: { value: '100' } })
    expect(screen.queryByText('0 以上の整数（円）を入れてください。')).toBeNull()
    expect(api.create).not.toHaveBeenCalled()
  })

  it('月謝に替えると、回数の赤い文は消え、名前の赤い文は残る', async () => {
    render(<PassCreateV8 />)
    await screen.findByLabelText('名前')
    fireEvent.change(screen.getByLabelText('回数'), { target: { value: '0' } })
    await act(async () => { fireEvent.click(getPageAction({ name: '下書き保存' })) })
    expect(await screen.findByText('1 以上の回数を入れてください。')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '月謝' }))
    expect(screen.queryByText('1 以上の回数を入れてください。')).toBeNull()
    expect(screen.getByText('名前を入れてください。')).toBeTruthy()
  })

  it('下書き保存は種類・名前・値段・回数・期限・使える予約を下書きとして保存して一覧へ戻る', async () => {
    render(<PassCreateV8 />)
    await screen.findByLabelText('名前')
    fill('ヨガ 10 回券', '15000')
    await act(async () => { fireEvent.click(getPageAction({ name: '下書き保存' })) })
    await waitFor(() => expect(api.create).toHaveBeenCalledWith('a', {
      kind: 'ticket',
      targetKind: 'booking',
      storeId: null,
      lineSalesEnabled: false,
      name: 'ヨガ 10 回券',
      price: 15000,
      count: 10,
      monthlyLimit: null,
      validDays: 180,
      menuIds: [],
      allowWithoutPass: true,
    }, expect.any(String)))
    expect(api.start).not.toHaveBeenCalled()
    await waitFor(() => expect(env.push).toHaveBeenCalledWith('/booking/menus?tab=passes'))
  })

  it('月謝は「1 か月の回数」を送り、回数は null にする', async () => {
    render(<PassCreateV8 />)
    await screen.findByLabelText('名前')
    fireEvent.click(screen.getByRole('button', { name: '月謝' }))
    fill('ヨガ 月 4 回', '9800')
    await act(async () => { fireEvent.click(getPageAction({ name: '下書き保存' })) })
    await waitFor(() => expect(api.create).toHaveBeenCalledWith('a', expect.objectContaining({ kind: 'monthly', count: null, monthlyLimit: 4 }), expect.any(String)))
  })

  it('［作る］は確かめの窓を出し、確かめたあとで保存して販売を始める', async () => {
    render(<PassCreateV8 />)
    await screen.findByLabelText('名前')
    fill('ヨガ 10 回券', '15000')
    fireEvent.click(screen.getByRole('button', { name: '作る' }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('変えられません')
    expect(dialog.textContent).toContain('LINEアカウント')
    expect(dialog.textContent).toContain('環境')
    expect(api.create).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '販売を始める' })) })
    await waitFor(() => expect(api.start).toHaveBeenCalledWith('a', 'p-new', 1))
    expect(api.create).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['機能がオフの時は店舗0件として案内する', () => new ApiError(403, 'disabled', 'FEATURE_DISABLED'), true],
    ['ほかの読み込み失敗は店舗0件に見せない', () => new ApiError(500, 'failed'), false],
  ])('店舗の候補：%s', async (_name, failure, absent) => {
    rtApi.listStores.mockReset().mockRejectedValue(failure())
    render(<PassCreateV8 />)
    await screen.findByLabelText('名前')
    const step2 = screen.getByRole('region', { name: /2 使える場所・予約/ })
    fireEvent.click(within(step2).getByRole('button', { name: '変更する' }))
    fireEvent.click(screen.getByRole('button', { name: '店頭のお会計（飲食店）' }))
    await act(async () => { await Promise.resolve() })
    const field = screen.getByRole('button', { name: /店舗/ }) as HTMLButtonElement
    expect(Boolean(screen.queryByText('飲食店の店舗があるアカウントで選べます。'))).toBe(absent)
    expect(field.disabled).toBe(absent)
  })

  it('店頭のお会計（飲食店）では店舗選択を必須にし、期限欄のそばに180日の上限を出して保存する', async () => {
    render(<PassCreateV8 />)
    await screen.findByLabelText('名前')
    fill('日替わりランチ 11回券', '10000')
    fireEvent.change(screen.getByLabelText('回数'), { target: { value: '11' } })

    const step2 = screen.getByRole('region', { name: /2 使える場所・予約/ })
    fireEvent.click(within(step2).getByRole('button', { name: '変更する' }))
    fireEvent.click(screen.getByRole('button', { name: '店頭のお会計（飲食店）' }))

    // 店舗を選ばずに保存しようとすると店舗欄にエラーを出す
    await act(async () => { fireEvent.click(getPageAction({ name: '下書き保存' })) })
    expect(await screen.findByText('使える店舗を選んでください。')).toBeTruthy()
    expect(api.create).not.toHaveBeenCalled()

    // 店舗を選ぶ（共通の選ぶ窓 EntitySelect を使う）
    fireEvent.click(screen.getByRole('button', { name: /店舗/ }))
    const storeDialog = await screen.findByRole('dialog', { name: /店舗/ })
    fireEvent.click(within(storeDialog).getByRole('radio', { name: 'ビストロ 見本 本店' }))
    fireEvent.click(within(storeDialog).getByRole('button', { name: '選択する' }))

    // 手順3の期限欄のすぐそばに180日上限が出ており、365日（1年）は選択肢に含まれない
    fireEvent.click(screen.getByRole('button', { name: '次へ' }))
    expect(await screen.findByText(/上限180日/)).toBeTruthy()
    fireEvent.click(screen.getByLabelText('期限'))
    expect(screen.queryByRole('option', { name: /1 年/ })).toBeNull()
    fireEvent.click(within(await screen.findByRole('option', { name: /6 か月/ })).getByRole('button'))

    await act(async () => { fireEvent.click(getPageAction({ name: '下書き保存' })) })
    await waitFor(() => expect(api.create).toHaveBeenCalledWith('a', expect.objectContaining({
      kind: 'ticket',
      targetKind: 'store_checkout',
      storeId: 'store-1',
      count: 11,
      validDays: 180,
      menuIds: [],
    }), expect.any(String)))
  })

  it('特商法の表記を保存するまで「LINE で売る印」は押せず理由を出し、保存後に印を付けられ、今すぐ買えるとは書かない', async () => {
    render(<PassCreateV8 />)
    await screen.findByLabelText('名前')
    fill('ランチ回数券', '5000')

    const step4 = screen.getByRole('region', { name: /4 LINE で売る/ })
    fireEvent.click(within(step4).getByRole('button', { name: '変更する' }))

    // まだLINEからは購入できないことを正直に出す
    expect(await screen.findByText(/今はまだお客さまがLINEの画面から購入することはできません/)).toBeTruthy()

    // 表記が未保存の間はスイッチがロック（aria-disabled）され、押してもオンにならず理由が表示される
    const toggle = screen.getByRole('switch', { name: 'LINE で売る印を付ける' })
    expect(toggle.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    expect(screen.getByText('LINEで売るには、先に特定商取引法に基づく事業者の表記を保存してください。', { selector: 'p' })).toBeTruthy()

    // 特商法の表記を登録する（未入力なら欄エラーを出し、6項目そろえて保存する）
    fireEvent.click(screen.getByRole('button', { name: '事業者の表記を登録する' }))
    const dialog = await screen.findByRole('dialog', { name: '特定商取引法に基づく表記' })
    fireEvent.click(within(dialog).getByRole('button', { name: '表記を保存する' }))
    expect(await within(dialog).findByText('販売事業者名を入れてください。')).toBeTruthy()
    expect(api.saveDisclosure).not.toHaveBeenCalled()

    fireEvent.change(within(dialog).getByLabelText('販売事業者名'), { target: { value: SAVED_DISCLOSURE.seller_name } })
    fireEvent.change(within(dialog).getByLabelText('運営統括責任者'), { target: { value: SAVED_DISCLOSURE.responsible_name } })
    fireEvent.change(within(dialog).getByLabelText('所在地'), { target: { value: SAVED_DISCLOSURE.address } })
    fireEvent.change(within(dialog).getByLabelText('電話番号'), { target: { value: SAVED_DISCLOSURE.phone } })
    fireEvent.change(within(dialog).getByLabelText('メールアドレス'), { target: { value: SAVED_DISCLOSURE.email } })
    fireEvent.change(within(dialog).getByLabelText('利用条件・返金特約'), { target: { value: SAVED_DISCLOSURE.refund_policy } })

    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '表記を保存する' })) })
    await waitFor(() => expect(api.saveDisclosure).toHaveBeenCalledWith('a', {
      seller_name: SAVED_DISCLOSURE.seller_name,
      responsible_name: SAVED_DISCLOSURE.responsible_name,
      address: SAVED_DISCLOSURE.address,
      phone: SAVED_DISCLOSURE.phone,
      email: SAVED_DISCLOSURE.email,
      refund_policy: SAVED_DISCLOSURE.refund_policy,
      expectedVersion: 0,
    }))

    // 保存後はスイッチが押せるようになり、オンにして下書き保存できる
    await waitFor(() => expect(screen.getByRole('switch', { name: 'LINE で売る印を付ける' }).getAttribute('aria-disabled')).toBeNull())
    fireEvent.click(screen.getByRole('switch', { name: 'LINE で売る印を付ける' }))
    await act(async () => { fireEvent.click(getPageAction({ name: '下書き保存' })) })
    await waitFor(() => expect(api.create).toHaveBeenCalledWith('a', expect.objectContaining({
      lineSalesEnabled: true,
    }), expect.any(String)))
  })

  it('特商法の表記をサーバーが断った時は、理由をその欄の下に出し、入力を残す', async () => {
    api.saveDisclosure.mockRejectedValueOnce(Object.assign(new Error('invalid'), {
      status: 422, fields: { email: 'メールアドレスの形を確かめてください。' },
    }))
    render(<PassCreateV8 />)
    await screen.findByLabelText('名前')
    const step4 = screen.getByRole('region', { name: /4 LINE で売る/ })
    fireEvent.click(within(step4).getByRole('button', { name: '変更する' }))
    fireEvent.click(await screen.findByRole('button', { name: '事業者の表記を登録する' }))
    const dialog = await screen.findByRole('dialog', { name: '特定商取引法に基づく表記' })
    for (const label of ['販売事業者名', '運営統括責任者', '所在地', '電話番号', 'メールアドレス', '利用条件・返金特約']) {
      fireEvent.change(within(dialog).getByLabelText(label), { target: { value: '見本の入力' } })
    }
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '表記を保存する' })) })

    expect(await within(dialog).findByText('メールアドレスの形を確かめてください。')).toBeTruthy()
    const email = within(dialog).getByLabelText('メールアドレス') as HTMLInputElement
    expect(email.getAttribute('aria-invalid')).toBe('true')
    expect(email.value).toBe('見本の入力')
    expect(within(dialog).getByLabelText('電話番号').getAttribute('aria-invalid')).not.toBe('true')
  })

  it('特商法の表記保存で409版競合が起きた時はぶつかりの帯を出し、最新を読み込んで続けられる', async () => {
    api.saveDisclosure.mockRejectedValueOnce(new ApiError(409, 'conflict', 'version_conflict'))
    api.disclosure
      .mockResolvedValueOnce({ success: true, data: null })
      .mockResolvedValueOnce({ success: true, data: { ...SAVED_DISCLOSURE, version: 3 } })
      .mockResolvedValueOnce({ success: true, data: { ...SAVED_DISCLOSURE, version: 3 } })

    render(<PassCreateV8 />)
    await screen.findByLabelText('名前')
    const step4 = screen.getByRole('region', { name: /4 LINE で売る/ })
    fireEvent.click(within(step4).getByRole('button', { name: '変更する' }))

    fireEvent.click(await screen.findByRole('button', { name: '事業者の表記を登録する' }))
    const dialog = await screen.findByRole('dialog', { name: '特定商取引法に基づく表記' })
    fireEvent.change(within(dialog).getByLabelText('販売事業者名'), { target: { value: '旧事業者名' } })
    fireEvent.change(within(dialog).getByLabelText('運営統括責任者'), { target: { value: '旧責任者' } })
    fireEvent.change(within(dialog).getByLabelText('所在地'), { target: { value: '旧住所' } })
    fireEvent.change(within(dialog).getByLabelText('電話番号'), { target: { value: '03-1111-1111' } })
    fireEvent.change(within(dialog).getByLabelText('メールアドレス'), { target: { value: 'old@example.test' } })
    fireEvent.change(within(dialog).getByLabelText('利用条件・返金特約'), { target: { value: '旧特約' } })

    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '表記を保存する' })) })
    // 入力を残したまま共通の SaveConflictBand が出る
    expect(await within(dialog).findByText(/特定商取引法に基づく表記を保存しました/)).toBeTruthy()
    expect((within(dialog).getByLabelText('販売事業者名') as HTMLInputElement).value).toBe('旧事業者名')

    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '最新を読み込んで続ける' })) })
    await waitFor(() => expect((within(dialog).getByLabelText('販売事業者名') as HTMLInputElement).value).toBe(SAVED_DISCLOSURE.seller_name))
  })

  it('閲覧のみの人には、保存・作るの帯を置かない', async () => {
    env.role = 'staff'
    render(<PassCreateV8 />)
    await screen.findByLabelText('名前')
    expect(screen.queryByRole('button', { name: '下書き保存' })).toBeNull()
    expect(screen.queryByRole('button', { name: '作る' })).toBeNull()
  })

  it('直すとき（?id=）は、下書きの種類だけ読み込み、版を添えて保存する。販売を始めた券は直せない', async () => {
    env.search = 'id=p-new'
    render(<PassCreateV8 />)
    await waitFor(() => expect((screen.getByLabelText('名前') as HTMLInputElement).value).toBe('ヨガ 10 回券'))
    await act(async () => { fireEvent.click(getPageAction({ name: '下書き保存' })) })
    await waitFor(() => expect(api.save).toHaveBeenCalledWith('a', 'p-new', expect.objectContaining({ expectedVersion: 1 })))
    cleanup()
    api.list.mockResolvedValue({ success: true, data: { items: [{ ...PLAN, status: 'on_sale' }], total: 1, summary: {} } })
    render(<PassCreateV8 />)
    expect(await screen.findByText('この回数券・月謝は直せません')).toBeTruthy()
  })
})

it('作成後の販売開始だけが失敗した時は窓と入力を保ち、同じ版の開始だけを再試行する', async () => {
  api.start.mockRejectedValueOnce(new Error('通信に失敗しました。'))
  render(<PassCreateV8 />)
  const name = await screen.findByLabelText('名前')
  fill('ヨガ 10 回券', '15000')
  fireEvent.click(screen.getByRole('button', { name: '作る' }))
  const dialog = await screen.findByRole('dialog')
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '販売を始める' })) })
  expect(api.create).toHaveBeenCalledTimes(1)
  expect(api.start).toHaveBeenCalledTimes(1)
  expect(screen.getByRole('dialog')).toBe(dialog)
  expect(name).toHaveProperty('value', 'ヨガ 10 回券')
  expect(screen.getByLabelText('値段')).toHaveProperty('value', '15000')
  expect(within(dialog).getByRole('alert').textContent).toBeTruthy()
  expect(env.push).not.toHaveBeenCalled()
  await act(async () => {
    const retry = within(dialog).getByRole('button', { name: 'もう一度' })
    fireEvent.click(retry); fireEvent.click(retry)
  })
  expect(api.create).toHaveBeenCalledTimes(1)
  expect(api.save).not.toHaveBeenCalled()
  expect(api.start.mock.calls).toEqual([['a', 'p-new', 1], ['a', 'p-new', 1]])
  expect(env.push).toHaveBeenCalledTimes(1)
})

it('作成の応答を確認できない時も窓を残し、同じ要求キーで一度だけ再送する', async () => {
  api.create.mockRejectedValueOnce(new TypeError('fetch failed'))
  render(<PassCreateV8 />)
  await screen.findByLabelText('名前')
  fill('ヨガ 10 回券', '15000')
  fireEvent.click(screen.getByRole('button', { name: '作る' }))
  const dialog = await screen.findByRole('dialog')
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '販売を始める' })) })
  expect(api.start).not.toHaveBeenCalled()
  expect(screen.getByRole('dialog')).toBe(dialog)
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'もう一度' })) })
  expect(api.create).toHaveBeenCalledTimes(2)
  expect(api.create.mock.calls[0]).toEqual(api.create.mock.calls[1])
  expect(api.start).toHaveBeenCalledTimes(1)
})

it('項目の理由を確認の窓にも出し、入力を直すまで再送せず、戻ると入力と欄の理由が残る', async () => {
  api.create.mockRejectedValueOnce(new ApiError(422, '入力を確認してください。', undefined, undefined, undefined, undefined, { name: 'この名前は既に使われています。' }))
  render(<PassCreateV8 />)
  const name = await screen.findByLabelText('名前')
  fill('ヨガ 10 回券', '15000')
  fireEvent.click(screen.getByRole('button', { name: '作る' }))
  const dialog = await screen.findByRole('dialog')
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '販売を始める' })) })
  expect(screen.getByRole('dialog')).toBe(dialog)
  expect(within(dialog).getByRole('alert').textContent).toContain('この名前は既に使われています。')
  expect(name).toHaveProperty('value', 'ヨガ 10 回券')
  const retry = within(dialog).getByRole('button', { name: 'もう一度' })
  expect(retry).toHaveProperty('disabled', true)
  fireEvent.click(retry)
  expect(api.create).toHaveBeenCalledTimes(1)
  expect(api.start).not.toHaveBeenCalled()
  fireEvent.click(within(dialog).getByRole('button', { name: '戻って直す' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(name).toHaveProperty('value', 'ヨガ 10 回券')
  expect(screen.getByText('この名前は既に使われています。')).toBeTruthy()
  fireEvent.change(name, { target: { value: 'ヨガ 12 回券' } })
  fireEvent.click(screen.getByRole('button', { name: '作る' }))
  const corrected = await screen.findByRole('dialog')
  expect(within(corrected).getByRole('button', { name: '販売を始める' })).toHaveProperty('disabled', false)
})

it('回数券の販売確認を閉じた後は古い確定から販売しない', async () => {
  render(<PassCreateV8 />)
  await screen.findByLabelText('名前')
  fill('ヨガ 10 回券', '15000')
  fireEvent.click(screen.getByRole('button', { name: '作る' }))
  const dialog = within(await screen.findByRole('dialog'))
  const button = dialog.getByRole('button', { name: '販売を始める' })
  const key = Object.keys(button).find(item => item.startsWith('__reactProps$'))!
  const held = (button as unknown as Record<string, { onClick: (e: unknown) => unknown }>)[key].onClick
  fireEvent.click(dialog.getByRole('button', { name: 'キャンセル' }))
  await act(async () => { await held({ defaultPrevented: false, preventDefault() {}, stopPropagation() {}, currentTarget: button, target: button }) })
  expect(api.create).not.toHaveBeenCalled()
  expect(api.start).not.toHaveBeenCalled()
})

it('回数券の内容を変えて戻しても古い販売確認を使わない', async () => {
  render(<PassCreateV8 />)
  await screen.findByLabelText('名前')
  fill('ヨガ 10 回券', '15000')
  const price = screen.getByLabelText('値段')
  fireEvent.click(screen.getByRole('button', { name: '作る' }))
  const dialog = within(await screen.findByRole('dialog'))
  const button = dialog.getByRole('button', { name: '販売を始める' })
  const key = Object.keys(button).find(item => item.startsWith('__reactProps$'))!
  const held = (button as unknown as Record<string, { onClick: (e: unknown) => unknown }>)[key].onClick
  fireEvent.change(price, { target: { value: '16000' } })
  fireEvent.change(price, { target: { value: '15000' } })
  await act(async () => { await held({ defaultPrevented: false, preventDefault() {}, stopPropagation() {}, currentTarget: button, target: button }) })
  expect(api.create).not.toHaveBeenCalled()
  expect(api.start).not.toHaveBeenCalled()
})
