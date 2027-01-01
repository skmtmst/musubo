import { ApiError } from '@/lib/api/transport/errors'
// @vitest-environment happy-dom
/*
 * 一斉配信の作成フォームにあるテスト送信を、本物の React で確かめる(#986)。
 *
 * 見る筋書き:
 *   1. 送信先を読み込んだだけでは実行履歴は0件。固定の日付や「成功」は出ない。
 *   2. 最初は自分だけを選び、ほかの登録した人には選んだ時だけ送る。
 *   3. HTTPの成功と配信の成功は別。0成功2失敗=エラー、1成功1失敗=要対応、
 *      2成功0失敗=成功で、文言と色が分かれる。
 *   4. テスト送信もLINE公式アカウントの送信枠を使うと説明する。
 */
import { setTextControlValue } from '@/test-utils/text-control'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const capturedTest = vi.hoisted(() => ({ send: undefined as undefined | (() => Promise<boolean | void>), close: undefined as undefined | ((value: boolean) => void) }))
vi.mock('./broadcast-editor-dialogs', async original => {
  const actual = await original<typeof import('./broadcast-editor-dialogs')>()
  return { ...actual, renderBroadcastEditorDialogs: (props: Parameters<typeof actual.renderBroadcastEditorDialogs>[0]) => {
    if (props.testDialogOpen) { capturedTest.send = props.handleTestSend; capturedTest.close = props.setTestDialogOpen }
    return actual.renderBroadcastEditorDialogs(props)
  } }
})

const sendApi = vi.hoisted(() => vi.fn())
const createApi = vi.hoisted(() => vi.fn())
const recipientsApi = vi.hoisted(() => vi.fn())
const account = vi.hoisted(() => ({ id: 'acc-1' }))
const updateApi = vi.hoisted(() => vi.fn())
const getApi = vi.hoisted(() => vi.fn())
const query = vi.hoisted(() => ({ value: '' }))

vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  const emptyList = async () => ({ success: true, data: [] })
  return {
    ...actual,
    api: {
      ...actual.api,
      broadcasts: {
        ...actual.api.broadcasts,
        create: createApi,
        testSend: sendApi,
        // 2回目以降のテスト送信は同じ下書きを版付きで更新する。
        update: updateApi,
        get: getApi,
        list: async () => ({ success: true, data: [] }),
        preflight: async () => ({ success: true, data: { audienceCount: 10 } }),
        previewCount: async () => ({ success: true, data: { count: 10 } }),
      },
      folders: { list: emptyList },
      scenarios: { list: emptyList },
      commonVars: { list: emptyList },
      friendFields: { list: emptyList },
      broadcastMessageAssets: { list: emptyList, upload: emptyList },
      templates: { list: emptyList },
      commonActions: { resources: async () => ({ success: true, data: [] }) },
      accountSettings: { getTestRecipients: recipientsApi },
    },
  }
})

vi.mock('next/link', () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a>,
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => '/broadcasts/new',
  useSearchParams: () => new URLSearchParams(query.value),
}))

vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: account.id, loading: false }),
}))

import BroadcastForm from './broadcast-form'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

async function flush() {
  await act(async () => {
    for (let step = 0; step < 10; step += 1) await Promise.resolve()
  })
}

async function renderForm(props: Partial<React.ComponentProps<typeof BroadcastForm>> = {}) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root.render(<BroadcastForm tags={[]} onSuccess={() => {}} onCancel={() => {}} {...props} />)
  })
  await flush()
}

function unmount() {
  act(() => {
    root.unmount()
  })
  container.remove()
  vi.clearAllMocks()
}

function setNativeValue(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  setTextControlValue(element, value)
}

async function fillMinimum() {
  const title = container.querySelector('input[placeholder="例：8月キャンペーンのお知らせ"]') as HTMLInputElement | null
  expect(title).not.toBeNull()
  const body = container.querySelector('[role="textbox"][placeholder="テキストを入力"]') as HTMLTextAreaElement | null
  expect(body).not.toBeNull()
  await act(async () => {
    setNativeValue(title!, '検証配信用の題')
    setNativeValue(body!, '検証配信用の本文')
  })
  await flush()
}

function dialog(): HTMLElement {
  const el = document.querySelector('[role="dialog"]')
  expect(el).not.toBeNull()
  return el as HTMLElement
}

async function openTestDialog() {
  await renderForm()
  await fillMinimum()
  const button = [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'テストを送る')
  expect(button).toBeDefined()
  await act(async () => {
    button!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
  await flush()
}

it('A/B有効時のテスト送信はA案だけと窓に示す', async () => {
  await renderForm()
  await fillMinimum()
  const add = [...container.querySelectorAll('button')].find(b => b.textContent?.trim() === 'B 案を追加')!
  await act(async () => { add.click() }); await flush()
  const send = [...container.querySelectorAll('button')].find(b => b.textContent?.trim() === 'テストを送る')!
  await act(async () => { send.click() }); await flush()
  expect(dialog().textContent).toContain('テスト送信は A案で送ります')
})

async function confirmTestSend() {
  const button = [...dialog().querySelectorAll('button')].find((b) => /に送る$/.test(b.textContent?.trim() ?? ''))
  expect(button).toBeDefined()
  await act(async () => {
    button!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
  await flush()
}

function resultBanner(): HTMLElement {
  const el = [...dialog().querySelectorAll('[data-design-part="notice"]')].find((p) =>
    /テスト送信(?:できませんでした|済み|に失敗)|一部を送信できませんでした/.test(p.textContent ?? ''),
  )
  expect(el, '結果の表示がない').toBeDefined()
  return el as HTMLElement
}

beforeEach(() => {
  account.id = 'acc-1'
  query.value = ''
  updateApi.mockImplementation(async (id: string, payload: Record<string, unknown>) => ({
    success: true,
    data: { id, version: Number(payload.expectedVersion) + 1 },
  }))
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('network is blocked in this test') }))
  createApi.mockResolvedValue({ success: true, data: { id: 'fake-draft', version: 1 } })
  recipientsApi.mockResolvedValue({
    success: true, operatorId: 'staff-1', staffFriends: {}, self: { id: 'r1', displayName: '架空担当A', pictureUrl: null },
    data: [
      { id: 'r1', displayName: '架空担当A', pictureUrl: null },
      { id: 'r2', displayName: '架空担当B', pictureUrl: null },
    ],
  })
})
afterEach(() => {
  unmount()
  vi.unstubAllGlobals()
})

describe('一斉配信のテスト送信（#986）', () => {
  it('確認窓ごとにテスト送信の操作を限定する', async () => {
    sendApi.mockResolvedValue({ success: true, sent: 2, failed: 0 })
    await openTestDialog()
    const oldSend = capturedTest.send!, oldClose = capturedTest.close!
    expect(oldSend).toBeTypeOf('function')
    const cancel = [...dialog().querySelectorAll('button')].find(b => b.textContent?.trim() === 'キャンセル')!
    await act(async () => { cancel.click() }); await flush()
    await act(async () => { await oldSend() }); await flush()
    expect(sendApi).not.toHaveBeenCalled()
    const reopen = [...container.querySelectorAll('button')].find(b => b.textContent?.trim() === 'テストを送る')!
    await act(async () => { reopen.click() }); await flush()
    act(() => oldClose(false))
    expect(dialog()).toBeTruthy()
    await act(async () => { await oldSend() }); await flush()
    expect(sendApi).not.toHaveBeenCalled()
    await confirmTestSend()
    expect(sendApi).toHaveBeenCalledTimes(1)
  })

  it('テスト送信の確認にLINEアカウントと環境を出す', async () => {
    await openTestDialog()
    expect(dialog().textContent).toContain('LINEアカウント')
    expect(dialog().textContent).toContain('環境')
  })
  it('下書き保存中にアカウントが変わったらテスト送信へ進まない', async () => {
    let finish!: (value: unknown) => void
    createApi.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    await openTestDialog()
    const button = [...dialog().querySelectorAll('button')].find(b => b.textContent?.trim() === '自分に送る')!
    await act(async () => { button.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(createApi).toHaveBeenCalled()
    account.id = 'acc-2'
    await act(async () => { root.render(<BroadcastForm tags={[]} onSuccess={() => {}} onCancel={() => {}} />) })
    await act(async () => { finish({ success: true, data: { id: 'fake-draft', version: 1 } }); await Promise.resolve() })
    expect(sendApi).not.toHaveBeenCalled()
  })
  it('送信先を読み込んだだけでは実行履歴は0件で、固定の成功・日時を出さない', async () => {
    await openTestDialog()
    expect(sendApi).not.toHaveBeenCalled()
    const text = dialog().textContent ?? ''
    expect(text).toContain('架空担当A')
    expect(text).toContain('架空担当B')
    expect(text).not.toContain('2026/08/23')
    expect(text).not.toContain('成功')
    // 画面のどこにも、実装と違う「送信枠を消費しない」説明を残さない。
    expect(document.body.textContent).not.toContain('送信枠を消費しません')
    expect(document.body.textContent).toContain('今月の送信枠を1通使います')
  })

  const boxes = () => [...dialog().querySelectorAll<HTMLInputElement>('input[type=checkbox]')]

  it('最初は自分だけを選び、ほかの登録した人には選ばない限り送らない', async () => {
    sendApi.mockResolvedValue({ success: true, sent: 1, failed: 0 })
    await openTestDialog()
    expect(boxes().map((box) => box.checked)).toEqual([true, false])
    expect(dialog().textContent).toContain('架空担当A自分')
    expect(dialog().textContent).toContain('ほかの登録した人（選んだ時だけ届きます）')
    await confirmTestSend()
    expect(sendApi).toHaveBeenCalledWith('fake-draft', ['r1'])
  })

  it('ほかの人も選ぶと、人数をボタンに出してその人にも送る', async () => {
    sendApi.mockResolvedValue({ success: true, sent: 2, failed: 0 })
    await openTestDialog()
    await act(async () => { boxes()[1].click() })
    expect(dialog().textContent).toContain('2人に送る')
    await confirmTestSend()
    expect(sendApi).toHaveBeenCalledWith('fake-draft', ['r1', 'r2'])
  })

  it('自分が分からない時は誰も選ばず、選ぶまで送れない。登録の場所を案内する', async () => {
    sendApi.mockResolvedValue({ success: true, sent: 1, failed: 0 })
    recipientsApi.mockResolvedValue({ success: true, operatorId: 'staff-1', staffFriends: {}, self: null, data: [{ id: 'r1', displayName: '架空担当A', pictureUrl: null }, { id: 'r2', displayName: '架空担当B', pictureUrl: null }] })
    await openTestDialog()
    expect(boxes().map((box) => box.checked)).toEqual([false, false])
    expect(dialog().querySelector('a')?.getAttribute('href')).toBe('/staff?guide=test')
    const pending = [...dialog().querySelectorAll('button')].find((b) => b.textContent?.trim() === '送る')!
    expect(pending.disabled).toBe(true)
    await act(async () => { boxes()[1].click() })
    await confirmTestSend()
    expect(sendApi).toHaveBeenCalledWith('fake-draft', ['r2'])
  })

  it('変えられない人には登録のボタンを出さず、頼む相手を伝える', async () => {
    recipientsApi.mockResolvedValue({ success: true, operatorId: 'staff-1', self: null, data: [] })
    await openTestDialog()
    expect(dialog().textContent).toContain('オーナーか管理者に、ユーザー管理での登録を頼んでください')
    expect(dialog().querySelector('a')).toBeNull()
  })

  it('6人目は選べず、上限を伝える', async () => {
    recipientsApi.mockResolvedValue({ success: true, operatorId: 'staff-1', self: null, staffFriends: {}, data: Array.from({ length: 6 }, (_, i) => ({ id: `p${i}`, displayName: `架空${i}`, pictureUrl: null })) })
    await openTestDialog()
    for (const box of boxes().slice(0, 5)) await act(async () => { box.click() })
    expect(boxes()[5].disabled).toBe(true)
    expect(dialog().textContent).toContain('1回に送れるのは5人までです')
  })

  it('サーバーに断られた時は、届いたかもしれないと言わず、送り直せる', async () => {
    sendApi.mockRejectedValueOnce(new ApiError(429, '短時間に繰り返し送信しています。10秒待ってからやり直してください'))
    await openTestDialog()
    await confirmTestSend()
    expect(dialog().textContent).toContain('送っていません。短時間に繰り返し送信しています')
    expect(dialog().textContent).not.toContain('届いている可能性')
    const actions = [...dialog().querySelectorAll('button')].map((b) => `${b.textContent?.trim()}:${b.disabled}`)
    expect(actions.some((action) => /(送る|もう一度.*):false$/.test(action)), actions.join(' ')).toBe(true)
  })

  it('0成功2失敗はエラーとして知らせ、成功扱いにしない', async () => {
    sendApi.mockResolvedValue({ success: true, sent: 0, failed: 2 })
    await openTestDialog()
    await confirmTestSend()
    expect(sendApi).toHaveBeenCalledWith('fake-draft', ['r1'])
    const banner = resultBanner()
    expect(banner.getAttribute('role')).toBe('alert')
    expect(banner.textContent).toContain('2名')
    expect(dialog().textContent).not.toContain('テスト送信しました（0件）')
    expect(dialog().textContent).not.toContain('成功')
  })

  it('1成功1失敗は要対応として出す', async () => {
    sendApi.mockResolvedValue({ success: true, sent: 1, failed: 1 })
    await openTestDialog()
    await confirmTestSend()
    const banner = resultBanner()
    expect(banner.textContent).toContain('一部を送信できませんでした')
    expect(banner.textContent).toContain('1名成功')
    expect(banner.textContent).toContain('1名失敗')
  })

  it('2成功0失敗だけ成功として知らせる', async () => {
    sendApi.mockResolvedValue({ success: true, sent: 2, failed: 0 })
    await openTestDialog()
    await confirmTestSend()
    const banner = resultBanner()
    expect(banner.textContent).toContain('テスト送信済み')
    expect(banner.textContent).not.toContain('失敗')
    expect(banner.textContent).toContain('2名成功')
  })

  it('実行した分だけ履歴に残り、API失敗も履歴へ入る', async () => {
    sendApi
      .mockResolvedValueOnce({ success: true, sent: 0, failed: 2 })
      .mockResolvedValueOnce({ success: true, sent: 2, failed: 0 })
    await openTestDialog()
    await confirmTestSend()
    // The acknowledged send is complete. Close its result and explicitly start the next test.
    const close = dialog().querySelector('button[aria-label="閉じる"]')!
    await act(async () => { close.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    const send = [...container.querySelectorAll('button')].find(button => button.textContent?.trim() === 'テストを送る')!
    await act(async () => { send.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    await flush()
    await confirmTestSend()
    expect(sendApi).toHaveBeenCalledTimes(2)
    const el = dialog()
    // 直近の結果は見出し側に、1つ前の結果は履歴側に残る。
    expect(el.textContent).toContain('これ以前の実行履歴')
    expect(el.textContent).toContain('届きませんでした')
    expect(el.textContent).toContain('2名成功')
  })
})

it('共通情報の不足は未送信と表示し、設定後に再テストできる', async () => {
  const message = 'テスト送信していません。「営業時間」の共通情報を確認してください。'
  sendApi.mockRejectedValueOnce(new ApiError(422, message, 'COMMON_VAR_UNRESOLVED')).mockResolvedValueOnce({success:true,sent:2,failed:0})
  await openTestDialog()
  await confirmTestSend()
  expect(dialog().textContent).toContain(message)
  expect(dialog().textContent).not.toContain('届いている可能性')
  const retry = [...dialog().querySelectorAll('button')].find(b => b.textContent?.trim() === 'もう一度') as HTMLButtonElement
  expect(retry.disabled).toBe(false)
  await act(async () => { retry.click() }); await flush()
  expect(sendApi).toHaveBeenCalledTimes(2)
  expect(dialog().textContent).toContain('テスト送信済み')
})

describe('確認の段の「自分に送ってみる」', () => {
  const stored = (over: Record<string, unknown> = {}) => ({
    id: 'draft-1', lineAccountId: 'acc-1', title: '秋の案内', messageType: 'text', messageContent: '保存した本文', messageBubbles: null,
    targetType: 'all', targetTagId: null, segmentConditions: null, scheduledAt: null, status: 'draft', draftStep: 'confirm', draftPayload: null,
    messageOptions: null, afterActionVersionId: null, trackLinks: false, version: 7, ...over,
  })
  async function openFromConfirm(row: Record<string, unknown>) {
    query.value = 'draft=draft-1&step=confirm'
    getApi.mockResolvedValue({ success: true, data: row })
    await renderForm({ currentStep: 'confirm', onStepChange: () => {} })
    const button = [...container.querySelectorAll('#broadcast-step-confirm button')].find((b) => b.textContent === '自分に送ってみる') as HTMLButtonElement
    await act(async () => { button.click() })
    await flush()
  }

  it('窓で宛先を見せてから送り、届いたことを確認の段にも出す', async () => {
    sendApi.mockResolvedValue({ success: true, sent: 2, failed: 0 })
    await openFromConfirm(stored())
    expect(sendApi).not.toHaveBeenCalled()
    expect(dialog().textContent).toContain('自分に送る')
    await confirmTestSend()
    // 何も変えていない下書きは保存しない。版が進むと、承認する人が古い版として断られる。
    expect(updateApi).not.toHaveBeenCalled()
    expect(sendApi).toHaveBeenCalledWith('draft-1', ['r1'])
    expect(container.querySelector('#broadcast-step-confirm')!.textContent).toContain('テスト送信が届きました')
  })

  it('届かなかった時は、確認の段でも届いたと言わない', async () => {
    sendApi.mockResolvedValue({ success: true, sent: 1, failed: 1 })
    await openFromConfirm(stored())
    await confirmTestSend()
    expect(container.querySelector('#broadcast-step-confirm')!.textContent).toContain('テスト送信で届かなかった宛先があります')
  })

  it('送信先が登録されていない時は、送るボタンを出さず登録の場所を案内する', async () => {
    recipientsApi.mockResolvedValue({ success: true, operatorId: 'staff-1', staffFriends: {}, self: null, data: [] })
    await openFromConfirm(stored())
    expect(dialog().textContent).toContain('テスト送信先がまだ登録されていません')
    expect([...dialog().querySelectorAll('button')].some((b) => /送る$/.test(b.textContent?.trim() ?? ''))).toBe(false)
    expect(dialog().querySelector('a')?.getAttribute('href')).toBe('/staff?guide=test')
  })

  it('予約中の配信を変えずに試しても、保存し直さず予約を残す', async () => {
    sendApi.mockResolvedValue({ success: true, sent: 2, failed: 0 })
    await openFromConfirm(stored({ status: 'scheduled', scheduledAt: '2099-10-05T01:00:00.000Z' }))
    await confirmTestSend()
    expect(updateApi).not.toHaveBeenCalled()
    expect(createApi).not.toHaveBeenCalled()
    expect(sendApi).toHaveBeenCalledWith('draft-1', ['r1'])
  })

  it('予約の日時が過ぎていても、日時なしの下書きにしてテストを送れる', async () => {
    sendApi.mockResolvedValue({ success: true, sent: 1, failed: 0 })
    await openFromConfirm(stored({ status: 'draft', scheduledAt: '2020-10-05T01:00:00.000Z' }))
    await confirmTestSend()
    expect(updateApi.mock.calls[0][1].scheduledAt).toBeNull()
    expect(sendApi).toHaveBeenCalledTimes(1)
  })

  it('予約中の配信を直してから試すと、予約が外れたことを画面に出す', async () => {
    sendApi.mockResolvedValue({ success: true, sent: 1, failed: 0 })
    await openFromConfirm(stored({ status: 'scheduled', scheduledAt: '2099-10-05T01:00:00.000Z' }))
    await act(async () => { dialog().querySelector<HTMLButtonElement>('button[aria-label="閉じる"]')!.click() })
    const title = container.querySelector('input[placeholder="例：8月キャンペーンのお知らせ"]') as HTMLInputElement
    await act(async () => { setNativeValue(title, '直した名前') })
    await flush()
    expect(container.textContent).not.toContain('予約は外れています')
    await act(async () => { ([...container.querySelectorAll('#broadcast-step-confirm button')].find((b) => b.textContent === '自分に送ってみる') as HTMLButtonElement).click() })
    await flush()
    await confirmTestSend()
    expect(updateApi).toHaveBeenCalledTimes(1)
    // 決めてあった日時は、下書きにも残す。
    expect(new Date(updateApi.mock.calls[0][1].scheduledAt).toISOString()).toBe('2099-10-05T01:00:00.000Z')
    expect(container.textContent).toContain('予約は外れています')
  })
})
