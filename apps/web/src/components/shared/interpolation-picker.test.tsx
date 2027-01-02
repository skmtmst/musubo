// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { InterpolationCandidate, InterpolationCandidatesRequest, InterpolationCandidatesResponse } from '@line-crm/shared'
import InterpolationPicker from './interpolation-picker'
import pickerStyles from './interpolation-picker.module.css'
import { installSharedStyles } from './shared-style-test-support'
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

it('左の種類は0件を省き全部利用不可は使えませんと表示し、説明は？へ収め、利用不可は下段に畳んで理由別に分け検索でも分かる', async () => {
  const insert = vi.fn(), reload = vi.fn()
  const storeItem: InterpolationCandidate = {
    id: 'store-name',
    token: '{{account.name}}',
    label: '店名',
    category: 'store',
    type: 'text',
    source: { kind: 'builtin', accountId: 'shop-a' },
    disabledReason: null,
    example: '見本の店',
    perRecipient: false,
  }
  const attachment: InterpolationCandidate = {
    ...candidate('attachment'),
    label: '本人確認書類',
    type: 'attachment',
    category: 'friend_field',
    token: '{{field.document}}',
  }
  const unavailable1: InterpolationCandidate = {
    ...candidate('res-date'),
    label: '予約の日時',
    category: 'reservation',
    token: '{{reservation.starts_at}}',
    disabledReason: { code: 'resolver_pending', message: 'この利用先では予約の項目をまだ使えません。' },
  }
  const unavailable2: InterpolationCandidate = {
    ...candidate('answer'),
    label: '好きな商品',
    category: 'form_answer',
    token: '{{answer:form1:block1}}',
    disabledReason: { code: 'mapping_required', message: '配布先に対応するフォームがありません。' },
  }

  render(
    <InterpolationPicker
      catalog={{
        scopeKey: 'a',
        capabilities: { dateOffset: true, daysUntil: true },
        state: 'ready',
        candidates: [candidate(), storeItem, attachment, unavailable1, unavailable2],
        reload,
      }}
      scopeKey="a"
      onInsert={insert}
    />,
  )

  fireEvent.click(screen.getByRole('button', { name: '差し込む' }))
  const dialog = await screen.findByRole('dialog', { name: '差し込む項目を選ぶ' })

  // 正常時は読み直すボタンを出さず、常設の長い説明も本文に置かず「？」の中に収める
  expect(within(dialog).queryByRole('button', { name: '読み直す' })).toBeNull()
  expect(within(dialog).queryByText(/受け取る人ごと/)).toBeNull()
  fireEvent.click(within(dialog).getByRole('button', { name: '差し込む項目の説明' }))
  expect(screen.getByText(/文字の差し込みと画像・PDFなどの添付は別の操作です/)).toBeTruthy()

  // 左の種類一覧：INTERPOLATION_CATEGORY_LABELS の順で、0件の種類（共通情報・その他）は出さず、全部利用不可の種類は「使えません」
  const nav = within(dialog).getByRole('navigation', { name: '差し込みの種類' })
  const navButtons = within(nav).getAllByRole('button')
  expect(navButtons.map(btn => btn.textContent)).toEqual([
    'すべて4',
    '名前1',
    '友だち情報使えません',
    '回答フォームの答え使えません',
    '予約の情報使えません',
    '配信日・日数2',
    'お店の情報1',
  ])
  expect(within(nav).queryByText('共通情報')).toBeNull()
  expect(within(nav).queryByText('その他')).toBeNull()

  // 初期状態では使えない項目は下段1行に畳まれている
  expect(within(dialog).queryByRole('button', { name: '本人確認書類を差し込む' })).toBeNull()
  expect(within(dialog).queryByRole('button', { name: '予約の日時を差し込む' })).toBeNull()

  // 「見る」で開くと理由ごとに分かれて並び、添付の項目だけ「添付」の札が付き、押しても差し込まない
  const toggleUnavailable = within(dialog).getByRole('button', { name: /見る/ })
  fireEvent.click(toggleUnavailable)
  expect(within(dialog).getByText('この利用先では予約の項目をまだ使えません。')).toBeTruthy()
  expect(within(dialog).getByText('配布先に対応するフォームがありません。')).toBeTruthy()
  const blockedAttachment = within(dialog).getByRole('button', { name: '本人確認書類を差し込む' })
  expect(blockedAttachment.getAttribute('aria-disabled')).toBe('true')
  expect(blockedAttachment.textContent).toContain('添付')
  expect(within(dialog).getByRole('button', { name: '名前を差し込む' }).textContent).not.toContain('文字')
  fireEvent.click(blockedAttachment)
  fireEvent.click(within(dialog).getByRole('button', { name: '好きな商品を差し込む' }))
  expect(insert).not.toHaveBeenCalled()

  // 一度畳んでから使えない項目名を検索すると、取得を増やさず該当の使えない項目と理由が分かる
  fireEvent.click(within(dialog).getByRole('button', { name: /たたむ/ }))
  expect(within(dialog).queryByRole('button', { name: '好きな商品を差し込む' })).toBeNull()
  fireEvent.change(within(dialog).getByRole('searchbox'), { target: { value: '好きな商品' } })
  expect(reload).not.toHaveBeenCalled()
  expect(within(dialog).getByRole('button', { name: '好きな商品を差し込む' }).getAttribute('aria-disabled')).toBe('true')
  expect(within(dialog).getByText('配布先に対応するフォームがありません。')).toBeTruthy()

  // 使える項目を検索して行を押すと即挿入して窓が閉じる
  fireEvent.change(within(dialog).getByRole('searchbox'), { target: { value: '名前' } })
  expect(within(dialog).queryByRole('button', { name: '好きな商品を差し込む' })).toBeNull()
  fireEvent.click(within(dialog).getByRole('button', { name: '名前を差し込む' }))
  expect(insert).toHaveBeenCalledWith('{{name}}')
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('読み込み中は骨組みを出し、失敗したときだけ失敗の知らせの中に読み直すを出す', async () => {
  const reload = vi.fn()
  const { rerender } = render(
    <InterpolationPicker
      catalog={{ scopeKey: 'a', capabilities: { dateOffset: false, daysUntil: false }, state: 'loading', candidates: [], reload }}
      scopeKey="a"
      onInsert={vi.fn()}
    />,
  )
  fireEvent.click(screen.getByRole('button', { name: '差し込む' }))
  const dialog = await screen.findByRole('dialog', { name: '差し込む項目を選ぶ' })
  expect(dialog.querySelectorAll('[data-skeleton]').length).toBeGreaterThan(0)
  expect(within(dialog).queryByRole('button', { name: '読み直す' })).toBeNull()

  rerender(
    <InterpolationPicker
      catalog={{ scopeKey: 'a', capabilities: { dateOffset: false, daysUntil: false }, state: 'failed', candidates: [], reload }}
      scopeKey="a"
      onInsert={vi.fn()}
    />,
  )
  const alert = within(dialog).getByRole('alert')
  const retryBtn = within(alert).getByRole('button', { name: '読み直す' })
  fireEvent.click(retryBtn)
  expect(reload).toHaveBeenCalledTimes(1)
})

it('開いている途中に権限が失われたら閉じ、権限が戻っても古い選択を開き直さない', async () => {
  const insert = vi.fn(), catalog = { scopeKey: 'a', capabilities: { dateOffset: true, daysUntil: true }, state: 'ready' as const, candidates: [candidate()], reload: vi.fn() }
  const { rerender } = render(<InterpolationPicker catalog={catalog} scopeKey="a" onInsert={insert} />)
  fireEvent.click(screen.getByRole('button', { name: '差し込む' }))
  await screen.findByRole('dialog')
  rerender(<InterpolationPicker catalog={catalog} scopeKey="a" onInsert={insert} lockedReason="閲覧のみです" />)
  expect(screen.queryByRole('dialog')).toBeNull()
  rerender(<InterpolationPicker catalog={catalog} scopeKey="a" onInsert={insert} />)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(insert).not.toHaveBeenCalled()
})

it('開いたあとに再描画前の権限変化・候補の利用不可化・scopeKey変更が起きた場合は差し込まない', async () => {
  const insert = vi.fn()
  let changeNow = true
  const baseCatalog = { scopeKey: 'a', capabilities: { dateOffset: false, daysUntil: false }, state: 'ready' as const, candidates: [candidate()], reload: vi.fn() }
  const { rerender } = render(<InterpolationPicker catalog={baseCatalog} scopeKey="a" canChangeNow={() => changeNow} onInsert={insert} />)
  fireEvent.click(screen.getByRole('button', { name: '差し込む' }))
  const row = await screen.findByRole('button', { name: '名前を差し込む' })

  // 再描画が走る前に canChangeNow が false へ変わった瞬間のクリックでも差し込まない
  changeNow = false
  fireEvent.click(row)
  expect(insert).not.toHaveBeenCalled()
  changeNow = true

  // 同じscopeKeyのまま候補が利用不可に変わった場合は押せない行へ移り差し込まない
  rerender(
    <InterpolationPicker
      catalog={{
        ...baseCatalog,
        candidates: [{ ...candidate(), disabledReason: { code: 'unavailable', message: '利用できなくなりました' } }],
      }}
      scopeKey="a"
      canChangeNow={() => changeNow}
      onInsert={insert}
    />,
  )
  expect(screen.queryByRole('button', { name: '名前を差し込む' })).toBeNull()
  fireEvent.click(row)
  expect(insert).not.toHaveBeenCalled()

  // scopeKey が変わったら窓自体が閉じて差し込まない
  rerender(<InterpolationPicker catalog={baseCatalog} scopeKey="b" canChangeNow={() => changeNow} onInsert={insert} />)
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('新しい回答の札は項目名を使い保存用の安定IDを変えない', () => {
  const item = { ...candidate(), token: '{{answer:form1:block1}}', label: 'ご希望の商品', category: 'form_answer' as const }
  expect(interpolationTokenSpecs([item])[0]).toMatchObject({ token: '{{answer:form1:block1}}', label: 'ご希望の商品', icon: 'idcard' })
})

async function chooseDates() {
  fireEvent.click(screen.getByRole('button', { name: '差し込む' }))
  const dialog = await screen.findByRole('dialog', { name: '差し込む項目を選ぶ' })
  const nav = within(dialog).getByRole('navigation', { name: '差し込みの種類' })
  fireEvent.click(within(nav).getByRole('button', { name: /配信日・日数/ }))
  return dialog
}

it('配信日・日数の行を押すと下に数や日付の欄が開き、検査して挿入し再度開くと初期化する', async () => {
  const insert = vi.fn()
  const catalog = { scopeKey: 'a', state: 'ready' as const, candidates: [], capabilities: { dateOffset: true, daysUntil: true }, reload: vi.fn() }
  render(<InterpolationPicker catalog={catalog} scopeKey="a" onInsert={insert} />)
  const dialog = await chooseDates()
  expect(screen.queryByText('条件に合う項目がありません。検索や種類を変えてください。')).toBeNull()

  // 行を押すまでは入力欄は閉じている
  expect(within(dialog).queryByRole('spinbutton', { name: '配信日の何日後' })).toBeNull()
  fireEvent.click(within(dialog).getByRole('button', { name: '何日後の日付を設定する' }))

  const input = within(dialog).getByRole('spinbutton', { name: '配信日の何日後' })
  for (const value of ['', '-1', '1000', '1.5']) {
    fireEvent.change(input, { target: { value } })
    fireEvent.click(within(dialog).getByRole('button', { name: '日付を差し込む' }))
    expect(insert).not.toHaveBeenCalled()
  }
  fireEvent.change(input, { target: { value: '27' } })
  fireEvent.click(within(dialog).getByRole('button', { name: '日付を差し込む' }))
  expect(insert).toHaveBeenCalledWith('{{date+27}}')

  const reopened = await chooseDates()
  fireEvent.click(within(reopened).getByRole('button', { name: '何日後の日付を設定する' }))
  expect((within(reopened).getByRole('spinbutton', { name: '配信日の何日後' }) as HTMLInputElement).value).toBe('1')

  fireEvent.click(within(reopened).getByRole('button', { name: '目標日までの日数を設定する' }))
  fireEvent.click(within(reopened).getByRole('button', { name: '日数を数える目標日' }))
  fireEvent.click(await screen.findByRole('button', { name: '今日' }))
  fireEvent.click(screen.getByRole('button', { name: '確定' }))
  fireEvent.click(within(reopened).getByRole('button', { name: '日数を差し込む' }))
  expect(insert.mock.calls[1][0]).toMatch(/^\{\{days_until:\d{4}-\d{2}-\d{2}\}\}$/)
})

it('日付計算の許可が無い利用先は理由を表示して操作を出さない', async () => {
  const catalog = { scopeKey: 'a', state: 'ready' as const, candidates: [], capabilities: { dateOffset: false, daysUntil: false }, reload: vi.fn() }
  render(<InterpolationPicker catalog={catalog} scopeKey="a" onInsert={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: '差し込む' }))
  await screen.findByRole('dialog')
  expect(screen.queryByRole('spinbutton')).toBeNull()
  expect(screen.getByText(/この送信では差し込める項目がありません/)).toBeTruthy()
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
  fireEvent.click(screen.getByRole('button', { name: '差し込む' }))
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '未選択の検索' } })
  fireEvent.click(screen.getByRole('button', { name: '閉じる' }))
  expect(insert).not.toHaveBeenCalled()
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '差し込む' }))
  expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('')
  fireEvent.click(screen.getByRole('button', { name: '名前を差し込む' }))
  expect(insert).toHaveBeenCalledExactlyOnceWith('{{name}}')
})

it('単一種類の未対応は件数つきで1行にまとめ、全部利用不可の種類を左で選ぶと理由を展開し、読み上げ名を保つ', async () => {
  const insert = vi.fn()
  const reservationItems: InterpolationCandidate[] = Array.from({ length: 6 }, (_, index) => ({
    ...candidate(`res-${index}`),
    label: `予約項目${index + 1}`,
    category: 'reservation',
    token: `{{reservation.item_${index}}}`,
    disabledReason: { code: 'resolver_pending', message: '一斉配信では予約ごとの値をまだ差し込めません。' },
  }))
  render(
    <InterpolationPicker
      catalog={{
        scopeKey: 'a',
        capabilities: { dateOffset: true, daysUntil: true },
        state: 'ready',
        candidates: [candidate(), ...reservationItems],
        reload: vi.fn(),
      }}
      scopeKey="a"
      onInsert={insert}
    />,
  )
  fireEvent.click(screen.getByRole('button', { name: '差し込む' }))
  const dialog = await screen.findByRole('dialog', { name: '差し込む項目を選ぶ' })

  // 単一種類の未対応は「予約の情報 6件は、この配信・送信ではまだ使えません」にまとまる
  expect(within(dialog).getByRole('button', { name: /予約の情報 6件は、この配信・送信ではまだ使えません/ })).toBeTruthy()

  // 行ボタンはネイティブbuttonでTab移動でき、読み上げは「名前を差し込む」のまま
  const nameBtn = within(dialog).getByRole('button', { name: '名前を差し込む' })
  expect(nameBtn.tagName).toBe('BUTTON')
  expect(nameBtn.getAttribute('tabindex')).not.toBe('-1')
  expect(nameBtn.getAttribute('aria-label')).toBe('名前を差し込む')

  // 左の「予約の情報（使えません）」を押すと、再クリック不要で理由と対象項目が開く
  const nav = within(dialog).getByRole('navigation', { name: '差し込みの種類' })
  fireEvent.click(within(nav).getByRole('button', { name: /予約の情報/ }))
  expect(within(dialog).getByText('一斉配信では予約ごとの値をまだ差し込めません。')).toBeTruthy()
  expect(within(dialog).getByRole('button', { name: '予約項目1を差し込む' }).getAttribute('aria-disabled')).toBe('true')
})

it('項目行は格子配置で名前列の幅を確保し、例の列を全行同じ左端から左そろえにして右端アクションの手前まで使う', async () => {
  const removeStyles = await installSharedStyles([['interpolation-picker', pickerStyles]])
  try {
    render(
      <InterpolationPicker
        catalog={{
          scopeKey: 'a',
          capabilities: { dateOffset: true, daysUntil: true },
          state: 'ready',
          candidates: [
            candidate('short-name'),
            {
              ...candidate('ff-4'),
              label: '友だち情報項目 04（顧客カルテ記録）',
              category: 'friend_field',
              token: '{{field.custom_4}}',
              example: '東京都渋谷区神南1-2-3 サンプルビル501号室',
            },
          ],
          reload: vi.fn(),
        }}
        scopeKey="a"
        onInsert={vi.fn()}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: '差し込む' }))
    const dialog = await screen.findByRole('dialog', { name: '差し込む項目を選ぶ' })
    const row = within(dialog).getByRole('button', { name: '友だち情報項目 04（顧客カルテ記録）を差し込む' })
    const nameEl = within(row).getByText('友だち情報項目 04（顧客カルテ記録）')
    const exampleEl = within(row).getByText('東京都渋谷区神南1-2-3 サンプルビル501号室')
    const actionEl = row.querySelector('[aria-hidden="true"]') as HTMLElement

    const rowStyle = getComputedStyle(row)
    const nameStyle = getComputedStyle(nameEl)
    const exampleStyle = getComputedStyle(exampleEl)
    const actionStyle = getComputedStyle(actionEl)

    expect(rowStyle.display).toBe('grid')
    expect(rowStyle.columnGap).not.toBe('0px')
    expect(nameStyle.textOverflow).toBe('ellipsis')
    expect(exampleStyle.textAlign).toBe('left')
    expect(exampleStyle.textOverflow).toBe('ellipsis')
    expect(actionStyle.flexBasis).toBe('auto')
  } finally {
    removeStyles()
  }
})

it('窓を開いた直後の焦点を「？」ではなく検索欄に置き、閉じたら元の［差し込む］ボタンへ戻す', async () => {
  render(
    <InterpolationPicker
      catalog={{
        scopeKey: 'a',
        capabilities: { dateOffset: true, daysUntil: true },
        state: 'ready',
        candidates: [candidate()],
        reload: vi.fn(),
      }}
      scopeKey="a"
      onInsert={vi.fn()}
    />,
  )
  const trigger = screen.getByRole('button', { name: '差し込む' })
  trigger.focus()
  expect(document.activeElement).toBe(trigger)
  fireEvent.click(trigger)

  const dialog = await screen.findByRole('dialog', { name: '差し込む項目を選ぶ' })
  const searchbox = within(dialog).getByRole('searchbox', { name: '差し込む項目を検索' })
  const helpBtn = within(dialog).getByRole('button', { name: '差し込む項目の説明' })

  await waitFor(() => expect(document.activeElement).toBe(searchbox))
  expect(document.activeElement).not.toBe(helpBtn)

  // 「閉じる」ボタンで閉じたとき元の［差し込む］ボタンへ焦点が戻る
  fireEvent.click(within(dialog).getByRole('button', { name: '閉じる' }))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '差し込む項目を選ぶ' })).toBeNull())
  expect(document.activeElement).toBe(trigger)

  // Escape キーで閉じたときも元の［差し込む］ボタンへ焦点が戻る
  fireEvent.click(trigger)
  const reopened = await screen.findByRole('dialog', { name: '差し込む項目を選ぶ' })
  await waitFor(() => expect(document.activeElement).toBe(within(reopened).getByRole('searchbox', { name: '差し込む項目を検索' })))
  fireEvent.keyDown(document, { key: 'Escape' })
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '差し込む項目を選ぶ' })).toBeNull())
  expect(document.activeElement).toBe(trigger)
})

it('全項目が利用不可なら候補一覧を出さず理由と行き先だけ示す',async()=>{
  const reason='この通知では差し込みの置き換えを行いません。個別トークから送ってください。'
  render(<InterpolationPicker scopeKey="disabled" onInsert={vi.fn()} catalog={{scopeKey:'disabled',state:'ready',candidates:[{...candidate(),disabledReason:{code:'unsupported_surface',message:reason}}],capabilities:{dateOffset:false,daysUntil:false},reload:vi.fn()}} />)
  fireEvent.click(screen.getByRole('button',{name:'差し込む'}))
  const dialog=await screen.findByRole('dialog')
  expect(within(dialog).getByText(reason)).toBeTruthy()
  expect(within(dialog).queryByRole('navigation',{name:'差し込みの種類'})).toBeNull()
  expect(within(dialog).queryByRole('button',{name:'名前を差し込む'})).toBeNull()
})
