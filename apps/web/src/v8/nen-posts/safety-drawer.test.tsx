// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, api, type PhotoSafetyHistory } from '@/lib/api'
import PhotoSafetyDrawer, { SAFETY_PERMISSION_REASON, SAFETY_RELOAD_REQUIRED_REASON } from './safety-drawer'
import {
  SAFETY_PREVIEW_CONFLICT_REASON, SAFETY_PREVIEW_ERROR_REASON, SAFETY_PREVIEW_LOADING_REASON, SAFETY_PREVIEW_REQUIRED_REASON,
} from './safety-model'

vi.mock('@/lib/api', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api, nenMembers: {
    ...actual.api.nenMembers,
    photoSafetyHistory: vi.fn(), photoSafetyPreview: vi.fn(), recheckPhotoSafety: vi.fn(), decidePhotoSafety: vi.fn(), interruptPhotoSafety: vi.fn(),
  }, staff: { ...actual.api.staff, list: vi.fn().mockResolvedValue({ success: true, data: [{ id: 'staff-1', name: '山田' }] }) } } }
})

const history = vi.mocked(api.nenMembers.photoSafetyHistory)
const preview = vi.mocked(api.nenMembers.photoSafetyPreview)
const recheck = vi.mocked(api.nenMembers.recheckPhotoSafety)
const decide = vi.mocked(api.nenMembers.decidePhotoSafety)
const interrupt = vi.mocked(api.nenMembers.interruptPhotoSafety)
const NOW = Date.parse('2026-11-30T03:00:00.000Z')
const SAMPLE_BLOB = new Blob(['png-bytes'], { type: 'image/png' })

let createdUrls: string[] = []
let revokedUrls: string[] = []

function safety(patch: Partial<PhotoSafetyHistory> = {}): PhotoSafetyHistory {
  return { status: 'ready', revision: 3, previewAvailable: true, reviewVersion: 2, checking: false, checkingAt: null, checkingBy: null, events: [
    { actor_id: 'staff-1', action: 'recheck', outcome: 'ready', reason: null, interrupted_actor_id: null, interrupted_at: null, revision: 3,
      original_etag: 'e1', original_sha256: 'abcdef0123456789abcdef', review_etag: 'r1', public_etag: 'p1', created_at: '2026-11-30T02:00:00.000Z' },
  ], ...patch }
}

function show(canDecide: boolean | null = true, scanStatus?: 'quarantined' | 'rejected', open = true, photoId: string | null = 'photo-1') {
  const onChanged = vi.fn()
  const rendered = render(<PhotoSafetyDrawer open={open} photoId={photoId} accountId="account-1" photoLabel="ポチ" scanStatus={scanStatus} canDecide={canDecide} onClose={vi.fn()} onChanged={onChanged} now={() => NOW} />)
  return { onChanged, ...rendered }
}

const footer = () => screen.getByRole('dialog', { name: /安全確認の判断/ }).querySelector('[data-window-actions]') as HTMLElement
const action = (name: string) => within(footer()).getByRole('button', { name }) as HTMLButtonElement

async function loadPreviewImage() {
  const image = await screen.findByRole('img', { name: 'ポチの写真' }) as HTMLImageElement
  fireEvent.load(image)
  return image
}

beforeEach(() => {
  vi.clearAllMocks()
  createdUrls = []
  revokedUrls = []
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
    const next = `blob:photo-safety-${createdUrls.length + 1}`
    createdUrls.push(next)
    return next
  })
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(url => { revokedUrls.push(url) })
  history.mockResolvedValue({ success: true, data: safety() })
  preview.mockResolvedValue(SAMPLE_BLOB)
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('写真が見つからないとき、読み直して状態を再取得できる', async () => {
  history.mockRejectedValueOnce(new ApiError(404, '見つかりません'))
  show(true)
  expect(await screen.findByText('この写真は見つかりませんでした')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'もう一度読み込む' }))
  expect(await loadPreviewImage()).toBeTruthy()
  expect(history).toHaveBeenCalledTimes(2)
})

describe('権限ごとのボタン', () => {
  it('判断できる人には、確認用の画像の表示成功後に［掲載してよい］［掲載しない］が押せる', async () => {
    show(true)
    const image = await screen.findByRole('img', { name: 'ポチの写真' }) as HTMLImageElement
    expect(image.getAttribute('src')).toBe('blob:photo-safety-1')
    expect(action('掲載してよい').disabled).toBe(true)
    fireEvent.load(image)
    await waitFor(() => expect(action('掲載してよい').disabled).toBe(false))
    expect(action('掲載しない').disabled).toBe(false)
    expect(action('掲載しない').getAttribute('aria-disabled')).not.toBe('true')
    expect(history).toHaveBeenCalledWith('photo-1', 'account-1')
    expect(preview).toHaveBeenCalledWith('photo-1', 'account-1', 3, expect.objectContaining({ signal: expect.any(AbortSignal) }))
  })

  it('閲覧のみ・一般スタッフには、ボタンを隠さず灰色にして理由を付け、履歴も画像も読まない', async () => {
    show(false)
    await waitFor(() => expect(within(footer()).getByRole('button', { name: '掲載してよい' })).toBeTruthy())
    for (const name of ['掲載してよい', '掲載しない']) {
      const button = action(name)
      // 隠さず、灰色（権限の鍵）にして、理由を読み上げ・吹き出しへ結ぶ。
      expect(button.getAttribute('aria-disabled')).toBe('true')
      expect(button.hasAttribute('data-permission-locked')).toBe(true)
      const describedBy = (button.getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean)
      expect(describedBy.map(id => document.getElementById(id)?.textContent).join(' ')).toContain(SAFETY_PERMISSION_REASON)
      fireEvent.click(button)
    }
    expect(screen.queryByRole('dialog', { name: /判断しますか/ })).toBeNull()
    expect(history).not.toHaveBeenCalled()
    expect(preview).not.toHaveBeenCalled()
    expect(decide).not.toHaveBeenCalled()
  })

  it('確認用画像の取得が 403 のときは権限不足の表示へ切り替え、ボタンを灰色＋理由にする', async () => {
    preview.mockRejectedValueOnce(new ApiError(403, 'forbidden'))
    show(true)
    await waitFor(() => expect(action('掲載してよい').getAttribute('aria-disabled')).toBe('true'))
    expect(action('掲載してよい').hasAttribute('data-permission-locked')).toBe(true)
    expect(document.body.textContent).toContain(SAFETY_PERMISSION_REASON)
    expect(screen.queryByRole('img', { name: 'ポチの写真' })).toBeNull()
  })

  it.each([
    ['印が無い', { previewAvailable: undefined }],
    ['印が false', { previewAvailable: false }],
  ])('写真を見る口が無い間（%s）は［掲載してよい］を灰色にして理由を出し、［掲載しない］［再確認する］は押せる', async (_name, patch) => {
    history.mockResolvedValue({ success: true, data: safety(patch) })
    show(true)
    await waitFor(() => expect(action('掲載しない').disabled).toBe(false))
    const approve = action('掲載してよい')
    expect(approve.disabled).toBe(true)
    expect(approve.getAttribute('aria-description')).toBe(SAFETY_PREVIEW_REQUIRED_REASON)
    expect(approve.getAttribute('title')).toBe(SAFETY_PREVIEW_REQUIRED_REASON)
    expect(document.body.textContent).toContain(SAFETY_PREVIEW_REQUIRED_REASON)
    expect(screen.queryByRole('img', { name: 'ポチの写真' })).toBeNull()
    expect(preview).not.toHaveBeenCalled()
    fireEvent.click(approve)
    expect(screen.queryByRole('dialog', { name: /掲載してよいと判断/ })).toBeNull()
    fireEvent.click(within(footer()).getByRole('button', { name: '詳細のその他操作' }))
    const recheckItem = await screen.findByRole('menuitem', { name: /再確認する/ }) as HTMLButtonElement
    expect(recheckItem.disabled).toBe(false)
  })

  it('隔離した写真は「隔離した」と出し、どの操作も出さない', async () => {
    history.mockResolvedValue({ success: true, data: safety({ status: 'rejected', previewAvailable: false }) })
    show(true, 'quarantined')
    expect((await screen.findAllByText('隔離した')).length).toBeGreaterThan(0)
    expect(screen.getByText('安全のため隔離しました。この写真はどこにも出ません。')).toBeTruthy()
    expect(footer()).toBeNull()
    expect(preview).not.toHaveBeenCalled()
  })

  it('権限を確かめている間（null）も押させない', async () => {
    show(null)
    await waitFor(() => expect(within(footer()).getByRole('button', { name: '掲載してよい' })).toBeTruthy())
    fireEvent.click(action('掲載してよい'))
    expect(screen.queryByRole('dialog', { name: /判断しますか/ })).toBeNull()
    expect(history).not.toHaveBeenCalled()
    expect(preview).not.toHaveBeenCalled()
  })

  it('出し直しの写真は［掲載してよい］を押せず、理由を分かる言葉で出す', async () => {
    history.mockResolvedValue({ success: true, data: safety({ status: 'reupload', previewAvailable: false }) })
    show(true)
    await waitFor(() => expect(screen.getAllByText(/元の画像が変わっていないと確かめられない/).length).toBeGreaterThan(0))
    expect(action('掲載してよい').disabled).toBe(true)
    expect(within(footer()).queryByRole('button', { name: '掲載しない' })).toBeNull()
  })

  it('確認中のまま11分を過ぎたときだけ［隔離する］が出る', async () => {
    history.mockResolvedValue({ success: true, data: safety({ status: 'pending', checking: true, checkingAt: new Date(NOW - 5 * 60_000).toISOString(), previewAvailable: false }) })
    show(true)
    await waitFor(() => expect(action('再確認する').disabled).toBe(true))
    expect(within(footer()).queryByRole('button', { name: '隔離する' })).toBeNull()
    cleanup()
    history.mockResolvedValue({ success: true, data: safety({ status: 'pending', checking: true, checkingAt: new Date(NOW - 12 * 60_000).toISOString(), previewAvailable: false }) })
    show(true)
    await waitFor(() => expect(action('隔離する').disabled).toBe(false))
  })
})

describe('審査用画像の読み込みと操作制御', () => {
  it('画像の取得中と表示完了まで［掲載してよい］を隠さず灰色＋理由にし、表示成功後に押せる', async () => {
    let resolveBlob!: (blob: Blob) => void
    preview.mockImplementationOnce(() => new Promise(resolve => { resolveBlob = resolve }))
    show(true)
    await waitFor(() => expect(screen.getByText(/確認用の写真を読み込んでいます/)).toBeTruthy())
    const approve = action('掲載してよい')
    expect(approve.disabled).toBe(true)
    expect(approve.getAttribute('title')).toBe(SAFETY_PREVIEW_LOADING_REASON)
    expect(approve.getAttribute('aria-description')).toBe(SAFETY_PREVIEW_LOADING_REASON)
    expect(action('掲載しない').disabled).toBe(false)
    fireEvent.click(approve)
    expect(screen.queryByRole('dialog', { name: /掲載してよいと判断/ })).toBeNull()

    await waitFor(() => expect(preview).toHaveBeenCalledTimes(1))
    await act(async () => { resolveBlob(SAMPLE_BLOB) })
    const image = await screen.findByRole('img', { name: 'ポチの写真' })
    expect(action('掲載してよい').disabled).toBe(true)
    expect(action('掲載してよい').getAttribute('title')).toBe(SAFETY_PREVIEW_LOADING_REASON)
    fireEvent.click(action('掲載してよい'))
    expect(screen.queryByRole('dialog', { name: /掲載してよいと判断/ })).toBeNull()

    fireEvent.load(image)
    await waitFor(() => expect(action('掲載してよい').disabled).toBe(false))
  })

  it('画像の表示に失敗したあとは承認できず、灰色＋理由と［読み直す］を出して再表示成功で押せるようになる', async () => {
    show(true)
    const brokenImage = await screen.findByRole('img', { name: 'ポチの写真' })
    expect(action('掲載してよい').disabled).toBe(true)
    fireEvent.error(brokenImage)

    const alert = await screen.findByRole('alert')
    const approve = action('掲載してよい')
    expect(approve.disabled).toBe(true)
    expect(approve.getAttribute('title')).toBe(SAFETY_PREVIEW_ERROR_REASON)
    expect(approve.getAttribute('aria-description')).toBe(SAFETY_PREVIEW_ERROR_REASON)
    expect(action('掲載しない').disabled).toBe(false)
    expect(revokedUrls).toEqual(['blob:photo-safety-1'])
    expect(screen.queryByRole('img', { name: 'ポチの写真' })).toBeNull()
    fireEvent.click(approve)
    expect(screen.queryByRole('dialog', { name: /掲載してよいと判断/ })).toBeNull()
    expect(decide).not.toHaveBeenCalled()

    fireEvent.click(within(alert).getByRole('button', { name: '読み直す' }))
    const reloadedImage = await screen.findByRole('img', { name: 'ポチの写真' }) as HTMLImageElement
    expect(reloadedImage.getAttribute('src')).toBe('blob:photo-safety-2')
    expect(action('掲載してよい').disabled).toBe(true)
    fireEvent.load(reloadedImage)
    await waitFor(() => expect(action('掲載してよい').disabled).toBe(false))
  })

  it.each([
    ['通信失敗', new TypeError('Failed to fetch'), SAFETY_PREVIEW_ERROR_REASON],
    ['版の不一致（409）', new ApiError(409, '写真の安全性を確認中です', 'PHOTO_SAFETY_PENDING'), SAFETY_PREVIEW_CONFLICT_REASON],
  ])('画像の読み込みが%sのときは［掲載してよい］を灰色＋理由にし、［読み直す］で回復できる', async (_label, failure, expectedReason) => {
    preview.mockRejectedValueOnce(failure)
    show(true)
    const alert = await screen.findByRole('alert')
    const approve = action('掲載してよい')
    expect(approve.disabled).toBe(true)
    expect(approve.getAttribute('title')).toBe(expectedReason)
    expect(approve.getAttribute('aria-description')).toBe(expectedReason)
    expect(action('掲載しない').disabled).toBe(false)
    expect(screen.queryByRole('img', { name: 'ポチの写真' })).toBeNull()
    const reloadButton = within(alert).getByRole('button', { name: '読み直す' })
    fireEvent.click(reloadButton)
    await loadPreviewImage()
    await waitFor(() => expect(action('掲載してよい').disabled).toBe(false))
    expect(history).toHaveBeenCalledTimes(2)
    expect(preview).toHaveBeenCalledTimes(2)
  })

  it('版が変わると前の object URL を片づけ、新しい版の表示が終わるまで［掲載してよい］を押せなくする', async () => {
    let resolveNextBlob!: (blob: Blob) => void
    preview.mockResolvedValueOnce(SAMPLE_BLOB).mockImplementationOnce(() => new Promise(resolve => { resolveNextBlob = resolve }))
    recheck.mockResolvedValueOnce({ success: true, data: { status: 'ready', revision: 4 } })
    history.mockResolvedValueOnce({ success: true, data: safety({ revision: 3 }) })
      .mockResolvedValue({ success: true, data: safety({ revision: 4 }) })

    show(true)
    await loadPreviewImage()
    await waitFor(() => expect(action('掲載してよい').disabled).toBe(false))
    expect(createdUrls).toEqual(['blob:photo-safety-1'])

    fireEvent.click(within(footer()).getByRole('button', { name: '詳細のその他操作' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: /再確認する/ }))
    const dialog = await screen.findByRole('dialog', { name: '安全確認をやり直しますか？' })
    fireEvent.click(within(dialog).getByRole('button', { name: '再確認する' }))

    await waitFor(() => expect(preview).toHaveBeenCalledWith('photo-1', 'account-1', 4, expect.anything()))
    expect(revokedUrls).toContain('blob:photo-safety-1')
    expect(action('掲載してよい').disabled).toBe(true)
    expect(action('掲載してよい').getAttribute('title')).toBe(SAFETY_PREVIEW_LOADING_REASON)
    expect(screen.queryByRole('img', { name: 'ポチの写真' })).toBeNull()

    await act(async () => { resolveNextBlob(SAMPLE_BLOB) })
    const nextImage = await screen.findByRole('img', { name: 'ポチの写真' }) as HTMLImageElement
    expect(nextImage.getAttribute('src')).toBe('blob:photo-safety-2')
    expect(action('掲載してよい').disabled).toBe(true)
    fireEvent.load(nextImage)
    await waitFor(() => expect(action('掲載してよい').disabled).toBe(false))
  })

  it('パネルを閉じると object URL を片づける', async () => {
    const { rerender, onChanged } = show(true)
    await loadPreviewImage()
    expect(createdUrls).toEqual(['blob:photo-safety-1'])
    expect(revokedUrls).toEqual([])
    rerender(<PhotoSafetyDrawer open={false} photoId="photo-1" accountId="account-1" photoLabel="ポチ" canDecide onClose={vi.fn()} onChanged={onChanged} now={() => NOW} />)
    await waitFor(() => expect(revokedUrls).toEqual(['blob:photo-safety-1']))
  })

  it('読み込み途中でパネルを閉じても object URL を残さない', async () => {
    let resolveBlob!: (blob: Blob) => void
    preview.mockImplementationOnce(() => new Promise(resolve => { resolveBlob = resolve }))
    const { rerender, onChanged } = show(true)
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(1))
    const signal = preview.mock.calls[0]?.[3]?.signal
    rerender(<PhotoSafetyDrawer open={false} photoId="photo-1" accountId="account-1" photoLabel="ポチ" canDecide onClose={vi.fn()} onChanged={onChanged} now={() => NOW} />)
    expect(signal?.aborted).toBe(true)
    await act(async () => { resolveBlob(SAMPLE_BLOB) })
    expect(createdUrls).toEqual([])
    expect(revokedUrls).toEqual([])
  })
})

describe('履歴', () => {
  it('担当は名前で出し、確認の表示記録も日本語で出して内部の ID は見せない', async () => {
    history.mockResolvedValue({ success: true, data: safety({ events: [
      { actor_id: 'staff-1', action: 'recheck', outcome: 'ready', reason: null, interrupted_actor_id: null, interrupted_at: null, revision: 3,
        original_etag: 'e1', original_sha256: 'abcdef0123456789abcdef', review_etag: 'r1', public_etag: 'p1', created_at: '2026-11-30T02:00:00.000Z' },
      { actor_id: 'staff-1', action: 'preview', outcome: 'loaded', reason: null, interrupted_actor_id: null, interrupted_at: null, revision: 3,
        original_etag: 'e1', original_sha256: 'abcdef0123456789abcdef', review_etag: 'r1', public_etag: null, created_at: '2026-11-30T02:05:00.000Z' },
    ] }) })
    show(true)
    expect(await screen.findByText(/再確認：問題なし（判断待ち）（山田）/)).toBeTruthy()
    expect(screen.getByText(/写真を確認：表示した（山田）/)).toBeTruthy()
    expect(document.body.textContent).not.toContain('staff-1')
    expect(document.body.textContent).toContain('abcdef012345')
  })
})

describe('確かめる窓', () => {
  it('押すとすぐには送らず、窓で確かめてから判断を送る', async () => {
    decide.mockResolvedValue({ success: true, data: { status: 'approved', revision: 4 } })
    const { onChanged } = show(true)
    await loadPreviewImage()
    await waitFor(() => expect(action('掲載してよい').disabled).toBe(false))
    fireEvent.click(action('掲載してよい'))
    const dialog = await screen.findByRole('dialog', { name: 'この写真を掲載してよいと判断しますか？' })
    expect(decide).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: '掲載してよい' }))
    await waitFor(() => expect(decide).toHaveBeenCalledWith('photo-1', { accountId: 'account-1', revision: 3, decision: 'approved' }))
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    expect(history).toHaveBeenCalledTimes(2)
  })

  it('［掲載しない］の窓は、最後のボタンがキャンセルと同じ大きさの赤い塗り', async () => {
    show(true)
    await waitFor(() => expect(action('掲載しない').disabled).toBe(false))
    fireEvent.click(action('掲載しない'))
    const dialog = await screen.findByRole('alertdialog', { name: 'この写真を掲載しないと判断しますか？' })
    const confirm = within(dialog).getByRole('button', { name: '掲載しない' })
    const cancel = within(dialog).getByRole('button', { name: 'キャンセル' })
    // 赤い塗り（danger）で、キャンセルと同じ並び・同じ大きさの指定。
    expect(confirm.getAttribute('data-variant')).toBe('danger')
    expect(confirm.className.split(' ').filter(name => !/danger|primary|secondary/.test(name)).sort())
      .toEqual(cancel.className.split(' ').filter(name => !/danger|primary|secondary/.test(name)).sort())
    expect(confirm.parentElement).toBe(cancel.parentElement)
    fireEvent.click(cancel)
    await waitFor(() => expect(screen.queryByRole('alertdialog', { name: /掲載しないと判断/ })).toBeNull())
    expect(decide).not.toHaveBeenCalled()
  })

  it('隔離は理由が無いと送らない', async () => {
    history.mockResolvedValue({ success: true, data: safety({ status: 'pending', checking: true, checkingAt: new Date(NOW - 12 * 60_000).toISOString(), previewAvailable: false }) })
    interrupt.mockResolvedValue({ success: true, data: { status: 'rejected', revision: 4 } })
    show(true)
    await waitFor(() => expect(action('隔離する').disabled).toBe(false))
    fireEvent.click(action('隔離する'))
    const dialog = await screen.findByRole('alertdialog', { name: '止まった確認を隔離しますか？' })
    fireEvent.click(within(dialog).getByRole('button', { name: '隔離する' }))
    expect(await within(dialog).findByText('隔離する理由を入力してください')).toBeTruthy()
    expect(interrupt).not.toHaveBeenCalled()
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: '担当が席を外したまま' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '隔離する' }))
    await waitFor(() => expect(interrupt).toHaveBeenCalledWith('photo-1', { accountId: 'account-1', revision: 3, reason: '担当が席を外したまま' }))
  })
})

describe('失敗のときの出し方', () => {
  it('409 は「ほかの人が操作しました」と出し、読み直しを促す', async () => {
    decide.mockRejectedValue(new ApiError(409, '写真の安全性を確認中です', 'PHOTO_SAFETY_PENDING'))
    show(true)
    await loadPreviewImage()
    await waitFor(() => expect(action('掲載してよい').disabled).toBe(false))
    fireEvent.click(action('掲載してよい'))
    const dialog = await screen.findByRole('dialog', { name: /掲載してよいと判断/ })
    fireEvent.click(within(dialog).getByRole('button', { name: '掲載してよい' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('ほかの人が操作しました。読み直して')
    history.mockResolvedValue({ success: true, data: safety({ status: 'approved', revision: 4, previewAvailable: false }) })
    fireEvent.click(within(alert).getByRole('button', { name: '読み直す' }))
    await waitFor(() => expect(screen.getAllByText('掲載してよいと判断済みです。').length).toBe(1))
  })

  it('結果が分からないとき（通信の切断・500）は、成功にも失敗にもせず読み直しを促す', async () => {
    for (const error of [new TypeError('Failed to fetch'), new ApiError(500, 'server')]) {
      cleanup()
      decide.mockRejectedValueOnce(error)
      const { onChanged } = show(true)
      await loadPreviewImage()
      await waitFor(() => expect(action('掲載してよい').disabled).toBe(false))
      fireEvent.click(action('掲載してよい'))
      const dialog = await screen.findByRole('dialog', { name: /掲載してよいと判断/ })
      fireEvent.click(within(dialog).getByRole('button', { name: '掲載してよい' }))
      const alert = await screen.findByRole('alert')
      expect(alert.textContent).toContain('結果を確かめられませんでした')
      expect(alert.textContent).not.toContain('失敗しました')
      expect(within(alert).getByRole('button', { name: '読み直す' })).toBeTruthy()
      expect(onChanged).not.toHaveBeenCalled()
      expect(screen.getAllByText('判断待ち').length).toBeGreaterThan(0)
    }
  })

  it('再確認で出し直しになったら、状態を読み直して理由を出す', async () => {
    recheck.mockRejectedValue(new ApiError(409, '写真の安全性を確認中です', 'PHOTO_REUPLOAD_REQUIRED'))
    history.mockResolvedValueOnce({ success: true, data: safety({ status: 'pending', previewAvailable: false }) }).mockResolvedValue({ success: true, data: safety({ status: 'reupload', revision: 4, previewAvailable: false }) })
    show(true)
    await waitFor(() => expect(action('再確認する').disabled).toBe(false))
    fireEvent.click(action('再確認する'))
    const dialog = await screen.findByRole('dialog', { name: '安全確認をやり直しますか？' })
    fireEvent.click(within(dialog).getByRole('button', { name: '再確認する' }))
    await waitFor(() => expect(screen.getAllByRole('alert').some(node => node.textContent?.includes('この写真は掲載できません'))).toBe(true))
    expect(action('掲載してよい').disabled).toBe(true)
  })
})

describe('読み直すまで止める', () => {
  it.each([
    ['409', new ApiError(409, '写真の安全性を確認中です', 'PHOTO_SAFETY_PENDING')],
    ['結果が分からない', new TypeError('Failed to fetch')],
    ['正常な応答の success: false', null],
  ])('%s のあとは、読み直しが成功するまで判断と再確認を押せない', async (_name, error) => {
    if (error) decide.mockRejectedValueOnce(error)
    else decide.mockResolvedValueOnce({ success: false, error: '保存できませんでした' })
    show(true)
    await loadPreviewImage()
    await waitFor(() => expect(action('掲載してよい').disabled).toBe(false))
    fireEvent.click(action('掲載してよい'))
    const dialog = await screen.findByRole('dialog', { name: /掲載してよいと判断/ })
    fireEvent.click(within(dialog).getByRole('button', { name: '掲載してよい' }))
    const alert = await screen.findByRole('alert')
    if (!error) expect(alert.textContent).toContain('結果を確かめられませんでした')
    for (const name of ['掲載してよい', '掲載しない']) {
      expect(action(name).disabled).toBe(true)
      expect(action(name).getAttribute('title')).toBe(SAFETY_RELOAD_REQUIRED_REASON)
      fireEvent.click(action(name))
    }
    expect(screen.queryByRole('dialog', { name: /判断しますか/ })).toBeNull()
    expect(screen.queryByRole('alertdialog')).toBeNull()
    fireEvent.click(within(footer()).getByRole('button', { name: '詳細のその他操作' }))
    const recheckItem = await screen.findByRole('menuitem', { name: /再確認する/ }) as HTMLButtonElement
    expect(recheckItem.disabled).toBe(true)
    expect(recheckItem.getAttribute('aria-description')).toBe(SAFETY_RELOAD_REQUIRED_REASON)
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    // 読み直しのボタンは押せる。読み直しと画像の表示が成功したら、また押せるようになる。
    const reload = within(alert).getByRole('button', { name: '読み直す' }) as HTMLButtonElement
    expect(reload.disabled).toBe(false)
    fireEvent.click(reload)
    await loadPreviewImage()
    await waitFor(() => expect(action('掲載してよい').disabled).toBe(false))
    expect(preview).toHaveBeenCalledTimes(2)
    expect(decide).toHaveBeenCalledTimes(1)
  })

  it('読み直しが失敗したら、止めたままにする', async () => {
    decide.mockRejectedValueOnce(new ApiError(409, 'conflict', 'PHOTO_SAFETY_PENDING'))
    show(true)
    await loadPreviewImage()
    await waitFor(() => expect(action('掲載してよい').disabled).toBe(false))
    fireEvent.click(action('掲載してよい'))
    fireEvent.click(within(await screen.findByRole('dialog', { name: /掲載してよいと判断/ })).getByRole('button', { name: '掲載してよい' }))
    const alert = await screen.findByRole('alert')
    history.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    fireEvent.click(within(alert).getByRole('button', { name: '読み直す' }))
    await screen.findByText('安全確認の状態を読み込めませんでした')
    history.mockResolvedValue({ success: true, data: safety() })
    fireEvent.click(screen.getByRole('button', { name: /もう一度|再読み込み|読み込む/ }))
    await loadPreviewImage()
    await waitFor(() => expect(action('掲載してよい').disabled).toBe(false))
  })
})

describe('処理中の表示', () => {
  it('成功のあとの読み直しが済んだら、処理中を外す', async () => {
    decide.mockResolvedValue({ success: true, data: { status: 'approved', revision: 4 } })
    show(true)
    await loadPreviewImage()
    await waitFor(() => expect(action('掲載してよい').disabled).toBe(false))
    fireEvent.click(action('掲載しない'))
    fireEvent.click(within(await screen.findByRole('alertdialog', { name: /掲載しないと判断/ })).getByRole('button', { name: '掲載しない' }))
    await waitFor(() => expect(history).toHaveBeenCalledTimes(2))
    const panel = screen.getByRole('dialog', { name: /安全確認の判断/ })
    await waitFor(() => expect(panel.getAttribute('aria-busy')).toBeNull())
    await waitFor(() => expect(action('掲載しない').disabled).toBe(false))
  })
})

describe('二重押し', () => {
  it('送っている間に何度押しても、判断は1回だけ送る', async () => {
    let resolve!: (value: { success: true; data: { status: 'approved'; revision: number } }) => void
    decide.mockImplementation(() => new Promise(done => { resolve = done }))
    show(true)
    await loadPreviewImage()
    await waitFor(() => expect(action('掲載してよい').disabled).toBe(false))
    fireEvent.click(action('掲載してよい'))
    const dialog = await screen.findByRole('dialog', { name: /掲載してよいと判断/ })
    const confirm = within(dialog).getByRole('button', { name: '掲載してよい' })
    fireEvent.click(confirm)
    fireEvent.click(confirm)
    fireEvent.click(confirm)
    await waitFor(() => expect(decide).toHaveBeenCalledTimes(1))
    await act(async () => { resolve({ success: true, data: { status: 'approved', revision: 4 } }) })
    expect(decide).toHaveBeenCalledTimes(1)
  })
})
