// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { InterpolationCandidate, InterpolationCandidatesRequest, InterpolationCandidatesResponse } from '@line-crm/shared'
import InterpolationPicker from './interpolation-picker'
import { useInterpolationCandidates, type InterpolationCandidateLoader } from './use-interpolation-candidates'
import { interpolationTokenSpecs, validInterpolationDate } from './interpolation-candidates'

const request: InterpolationCandidatesRequest = { accountId: 'shop-a', surface: 'template', media: 'line' }
const candidate = (id = 'name'): InterpolationCandidate => ({ id, token: '{{name}}', label: '名前', category: 'name', type: 'text', source: { kind: 'builtin', accountId: 'shop-a' }, disabledReason: null, example: '山田さん', perRecipient: true })
const response = (req = request, candidates = [candidate()]): InterpolationCandidatesResponse => ({ ...req, capabilities: { dateOffset: true, daysUntil: true }, targetAccountIds: req.targetAccountIds ?? [req.accountId], candidates })
const deferred = () => { let resolve!: (value: InterpolationCandidatesResponse) => void; const promise = new Promise<InterpolationCandidatesResponse>(done => { resolve = done }); return { promise, resolve } }
afterEach(cleanup)

it('店・利用先・媒体・配布先・権限の変更で古い応答を破棄し、読み直し中は候補を隠す', async () => {
  const pending: ReturnType<typeof deferred>[] = []
  const load: InterpolationCandidateLoader = vi.fn(() => { const task = deferred(); pending.push(task); return task.promise })
  const { result, rerender } = renderHook(({ req, permission }) => useInterpolationCandidates(req, load, permission), { initialProps: { req: request, permission: 'edit' } })
  await waitFor(() => expect(pending).toHaveLength(1))
  const next = { ...request, accountId: 'shop-b' }
  rerender({ req: next, permission: 'edit' })
  expect(result.current.candidates).toEqual([])
  await waitFor(() => expect(pending).toHaveLength(2))
  await act(async () => pending[0].resolve(response()))
  expect(result.current.state).toBe('loading')
  await act(async () => pending[1].resolve(response(next, [candidate('b')])))
  expect(result.current.candidates[0].id).toBe('b')
  act(() => result.current.reload())
  expect(result.current.candidates).toEqual([])
  await waitFor(() => expect(pending).toHaveLength(3))
  rerender({ req: next, permission: 'readonly' })
  await waitFor(() => expect(pending).toHaveLength(4))
  await act(async () => pending[2].resolve(response(next)))
  expect(result.current.candidates).toEqual([])
  await act(async () => pending[3].resolve(response(next)))
  expect(result.current.state).toBe('ready')
  for (const req of [{ ...next, surface: 'chat' as const }, { ...next, media: 'email' as const }, { ...next, targetAccountIds: ['shop-c'] }]) {
    rerender({ req, permission: 'readonly' })
    expect(result.current.candidates).toEqual([])
    await act(async () => {})
  }
})

it('失敗と範囲違いを空一覧の成功にせず、読み直して復旧できる', async () => {
  const load = vi.fn<InterpolationCandidateLoader>().mockRejectedValueOnce(new Error('private detail')).mockResolvedValueOnce(response({ ...request, accountId: 'wrong' })).mockResolvedValue(response())
  const { result } = renderHook(() => useInterpolationCandidates(request, load))
  await waitFor(() => expect(result.current.state).toBe('failed'))
  act(() => result.current.reload())
  await waitFor(() => expect(load).toHaveBeenCalledTimes(2))
  await waitFor(() => expect(result.current.state).toBe('failed'))
  act(() => result.current.reload())
  await waitFor(() => expect(result.current.state).toBe('ready'))
})

it('検索は取得を増やさず、添付と利用不可の理由を表示して差し込まない', async () => {
  const insert = vi.fn(), reload = vi.fn()
  const attachment = { ...candidate('attachment'), label: '本人確認書類', type: 'attachment' as const, category: 'friend_field' as const, token: '{{field.document}}' }
  const unavailable = { ...candidate('answer'), label: '好きな商品', category: 'form_answer' as const, token: '{{answer:form1:block1}}', disabledReason: { code: 'resolver_pending' as const, message: 'この利用先ではまだ使えません。' } }
  render(<InterpolationPicker catalog={{ scopeKey: 'a', capabilities: { dateOffset: true, daysUntil: true }, state: 'ready', candidates: [candidate(), attachment, unavailable], reload }} scopeKey="a" onInsert={insert} />)
  fireEvent.click(screen.getByRole('button', { name: '項目を選ぶ' }))
  expect(await screen.findByRole('dialog')).toBeTruthy()
  expect(screen.getByRole('button', { name: '本人確認書類を差し込む' }).getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(screen.getByRole('button', { name: '本人確認書類を差し込む' }))
  fireEvent.click(screen.getByRole('button', { name: '好きな商品を差し込む' }))
  expect(insert).not.toHaveBeenCalled()
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '名前' } })
  expect(screen.queryByRole('button', { name: '好きな商品を差し込む' })).toBeNull()
  expect(reload).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '名前を差し込む' }))
  expect(insert).toHaveBeenCalledWith('{{name}}')
})

it('開いている途中に権限が失われたら閉じ、権限が戻っても古い選択を開き直さない', async () => {
  const insert = vi.fn(), catalog = { scopeKey: 'a', capabilities: { dateOffset: true, daysUntil: true }, state: 'ready' as const, candidates: [candidate()], reload: vi.fn() }
  const { rerender } = render(<InterpolationPicker catalog={catalog} scopeKey="a" onInsert={insert} />)
  fireEvent.click(screen.getByRole('button', { name: '項目を選ぶ' }))
  await screen.findByRole('dialog')
  rerender(<InterpolationPicker catalog={catalog} scopeKey="a" onInsert={insert} lockedReason="閲覧のみです" />)
  expect(screen.queryByRole('dialog')).toBeNull()
  rerender(<InterpolationPicker catalog={catalog} scopeKey="a" onInsert={insert} />)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(insert).not.toHaveBeenCalled()
})

it('新しい回答の札は項目名を使い保存用の安定IDを変えない', () => {
  const item = { ...candidate(), token: '{{answer:form1:block1}}', label: 'ご希望の商品', category: 'form_answer' as const }
  expect(interpolationTokenSpecs([item])[0]).toMatchObject({ token: '{{answer:form1:block1}}', label: 'ご希望の商品', icon: 'idcard' })
})

async function chooseDates() {
  fireEvent.click(screen.getByRole('button', { name: '項目を選ぶ' }))
  fireEvent.click(await screen.findByRole('button', { name: '差し込みの種類' }))
  fireEvent.click(await screen.findByRole('button', { name: '配信日・日数' }))
}

it('任意の日数を検査して挿入し、再度開いたときは入力を初期化する', async () => {
  const insert = vi.fn()
  const catalog = { scopeKey: 'a', state: 'ready' as const, candidates: [], capabilities: { dateOffset: true, daysUntil: true }, reload: vi.fn() }
  render(<InterpolationPicker catalog={catalog} scopeKey="a" onInsert={insert} />)
  await chooseDates()
  expect(screen.queryByText('条件に合う項目がありません。検索や種類を変えてください。')).toBeNull()
  const input = screen.getByRole('spinbutton', { name: '配信日の何日後' })
  for (const value of ['', '-1', '1000', '1.5']) {
    fireEvent.change(input, { target: { value } })
    fireEvent.click(screen.getByRole('button', { name: '日付を差し込む' }))
    expect(insert).not.toHaveBeenCalled()
  }
  fireEvent.change(input, { target: { value: '27' } })
  fireEvent.click(screen.getByRole('button', { name: '日付を差し込む' }))
  expect(insert).toHaveBeenCalledWith('{{date+27}}')
  await chooseDates()
  expect((screen.getByRole('spinbutton') as HTMLInputElement).value).toBe('1')
  fireEvent.click(screen.getByRole('button', { name: '日数を数える目標日' }))
  fireEvent.click(await screen.findByRole('button', { name: '今日' }))
  fireEvent.click(screen.getByRole('button', { name: '確定' }))
  fireEvent.click(screen.getByRole('button', { name: '日数を差し込む' }))
  expect(insert.mock.calls[1][0]).toMatch(/^\{\{days_until:\d{4}-\d{2}-\d{2}\}\}$/)
})

it('日付計算の許可が無い利用先は理由を表示して操作を出さない', async () => {
  const catalog = { scopeKey: 'a', state: 'ready' as const, candidates: [], capabilities: { dateOffset: false, daysUntil: false }, reload: vi.fn() }
  render(<InterpolationPicker catalog={catalog} scopeKey="a" onInsert={vi.fn()} />)
  await chooseDates()
  expect(screen.queryByRole('spinbutton')).toBeNull()
  expect(screen.getByText('この利用先では、配信日の何日後という日付は使えません。')).toBeTruthy()
  expect(screen.getByText('この利用先では、目標日までの日数は使えません。')).toBeTruthy()
})

it('空の記法や空の利用不可理由を選べる札にせず、空店では取得しない', async () => {
  expect(interpolationTokenSpecs([{ ...candidate(), token: '' }])).toEqual([])
  expect(interpolationTokenSpecs([{ ...candidate(), disabledReason: { code: 'unavailable', message: '' } }])[0].unknown).toBe(true)
  const load = vi.fn<InterpolationCandidateLoader>().mockResolvedValue(response())
  const { result } = renderHook(() => useInterpolationCandidates({ ...request, accountId: '' }, load))
  await act(async () => {})
  expect(result.current.state).toBe('idle')
  expect(load).not.toHaveBeenCalled()
})

it('利用先・媒体・配布先の変更前に開始した応答を適用しない', async () => {
  for (const next of [{ ...request, surface: 'chat' as const }, { ...request, media: 'email' as const }, { ...request, targetAccountIds: ['other'] }]) {
    const old = deferred(), fresh = deferred()
    const load = vi.fn<InterpolationCandidateLoader>().mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise)
    const { result, rerender, unmount } = renderHook(({ req }) => useInterpolationCandidates(req, load), { initialProps: { req: request } })
    await waitFor(() => expect(load).toHaveBeenCalledTimes(1))
    rerender({ req: next })
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2))
    await act(async () => old.resolve(response()))
    expect(result.current.candidates).toEqual([])
    await act(async () => fresh.resolve(response(next)))
    expect(result.current.state).toBe('ready')
    unmount()
  }
})

it.each([['2026-02-30', false], ['2026-02-29', false], ['2028-02-29', true], ['2000-02-29', true], ['2100-02-29', false], ['2026-2-03', false], ['2026/02/03', false], ['', false]])('計算日の実在と書式を確かめる: %s', (value, valid) => { expect(validInterpolationDate(String(value))).toBe(valid) })


it('候補検索を閉じても親の本文を変えず、開き直すと条件を戻す', async () => {
  const insert = vi.fn()
  const catalog = { scopeKey: 'a', state: 'ready' as const, candidates: [candidate()], capabilities: { dateOffset: true, daysUntil: true }, reload: vi.fn() }
  render(<InterpolationPicker catalog={catalog} scopeKey="a" onInsert={insert} />)
  fireEvent.click(screen.getByRole('button', { name: '項目を選ぶ' }))
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '未選択の検索' } })
  fireEvent.click(screen.getByRole('button', { name: '閉じる' }))
  expect(insert).not.toHaveBeenCalled()
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '項目を選ぶ' }))
  expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('')
  fireEvent.click(screen.getByRole('button', { name: '名前を差し込む' }))
  expect(insert).toHaveBeenCalledExactlyOnceWith('{{name}}')
})
