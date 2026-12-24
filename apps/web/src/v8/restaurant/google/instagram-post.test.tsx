import { beforeEach as seedIdentity } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
// @vitest-environment happy-dom
/*
 * Instagram 同時投稿の表示仕様。
 * 守るのは BEHAVIOR.md に書いた決めごと：
 *  - 札のことばは4つ（なし・送信中・済み・失敗）。送る前（出す設定だがまだ結果が無い）と `instagram === null` は札を出さない。
 *  - 送信中のあいだは3秒おきに静かに読み直し、終わったら止める（instagram-crosspost-background.pen）。
 *  - 「Instagram へ再送」は失敗したときだけ。
 *  - 投稿を作る画面の区画は、Instagram をつないでいるときだけ出す（「出す＝使える」）。
 */
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { InstagramConnectionStatus } from '@line-crm/shared'
import type { GooglePost, GooglePostInstagram, GooglePostListData } from '@/lib/restaurant-google-api'
import { PostConfirm, PostEditor, PostsBoard } from './posts'
import ToastHost, { clearToastsForTest } from '@/components/shared/toast'

const fixture = vi.hoisted(() => ({
  posts: vi.fn(),
  post: vi.fn(),
  syncPosts: vi.fn(),
  cancelPost: vi.fn(),
  removePost: vi.fn(),
  retryInstagram: vi.fn(),
  createPost: vi.fn(),
  savePost: vi.fn(),
  publishPost: vi.fn(),
  igConnection: vi.fn(),
  mediaList: vi.fn(),
  mediaDownload: vi.fn(),
  mediaReadContent: vi.fn(),
  mediaPrepare: vi.fn(),
  mediaComplete: vi.fn(),
  mediaDetail: vi.fn(),
}))
const autoCrop = vi.hoisted(() => vi.fn())
const ratioOf = vi.hoisted(() => vi.fn())
vi.mock('./post-image-auto-crop', () => ({ autoCropForInstagram: autoCrop, imageRatioOf: ratioOf }))

vi.mock('@/lib/restaurant-google-api', () => ({
  restaurantGoogleApi: {
    posts: fixture.posts,
    post: fixture.post,
    syncPosts: fixture.syncPosts,
    cancelPost: fixture.cancelPost,
    removePost: fixture.removePost,
    retryInstagram: fixture.retryInstagram,
    createPost: fixture.createPost,
    savePost: fixture.savePost,
    publishPost: fixture.publishPost,
  },
}))

vi.mock('@/lib/api', () => ({
  api: {
    instagram: { connection: fixture.igConnection },
    media: { list: fixture.mediaList, download: fixture.mediaDownload, readContent: fixture.mediaReadContent, prepareUploads: fixture.mediaPrepare, completeUpload: fixture.mediaComplete, detail: fixture.mediaDetail, contentUrl: (id: string) => `https://example.test/media/${id}` },
  },
  ApiError: class ApiError extends Error {},
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/restaurant-test/google',
  useSearchParams: () => new URLSearchParams(),
}))

const go = vi.fn()

function ig(patch: Partial<GooglePostInstagram>): GooglePostInstagram {
  return { enabled: true, caption: null, mediaId: null, status: 'none', permalink: null, error: null, ...patch }
}

function post(id: string, patch: Partial<GooglePost>): GooglePost {
  return {
    id,
    kind: 'standard',
    origin: 'admin',
    summary: `本文 ${id}`,
    title: null,
    schedule: null,
    cta: null,
    offer: null,
    media: [],
    instagram: null,
    publishMode: 'now',
    status: 'draft',
    googleState: null,
    searchUrl: null,
    staffName: null,
    error: null,
    createdAt: '2026-10-07T01:00:00.000Z',
    sentAt: null,
    publishedAt: null,
    updatedAt: '2026-10-07T01:00:00.000Z',
    ...patch,
  }
}

function listOf(posts: GooglePost[]): GooglePostListData {
  return {
    success: true,
    posts,
    page: 1,
    perPage: 20,
    total: posts.length,
    counts: { all: posts.length, draft: 0, published: 0, attention: 0, scheduled: 0 },
    writeEnabled: true,
    permissions: { canPublish: true },
  }
}

function connection(state: InstagramConnectionStatus['state']) {
  return Promise.resolve({ success: true as const, data: { state, replyEnabled: false as const } })
}

afterEach(() => { clearToastsForTest();
  cleanup()
  vi.resetAllMocks()
  vi.unstubAllGlobals()
})

const registeredImage = {
  id: 'media-1', lineAccountId: 'acc-1', folderId: null, kind: 'image',
  filename: '料理写真.jpg', mimeType: 'image/jpeg', sizeBytes: 12,
  width: 1200, height: 900, durationMs: null, url: '', uploadedBy: null,
  createdAt: '2026-10-29T00:00:00Z',
}

describe('投稿一覧の Instagram の札（★V8-B `HEEN9`）', () => {
  it('絵のことば3つだけを出し、送る前と未対応の投稿には札を出さない', async () => {
    fixture.posts.mockResolvedValue(listOf([
      post('p-done', { status: 'published', instagram: ig({ status: 'published' }) }),
      post('p-failed', { status: 'published', instagram: ig({ status: 'failed', error: '画像を読めませんでした' }) }),
      post('p-off', { instagram: ig({ enabled: false }) }),
      post('p-before', { instagram: ig({ status: 'none' }) }),
      post('p-unsupported', { instagram: null }),
    ]))

    render(<PostsBoard accountId="acc-1" go={go} />)

    expect(await screen.findByText('Instagram 済み')).toBeTruthy()
    expect(screen.getByText('Instagram 失敗・もう一度送る')).toBeTruthy()
    expect(screen.getByText('Instagram なし')).toBeTruthy()
    // 送る前（p-before）と未対応（p-unsupported）の分は増えない。
    expect(screen.queryAllByText(/^Instagram (済み|失敗・もう一度送る|なし)$/)).toHaveLength(3)
  })

  it('失敗した投稿の「…」にだけ「Instagram へ再送」が出て、押すと再送の口を呼ぶ', async () => {
    fixture.posts.mockResolvedValue(listOf([
      post('p-failed', { summary: '失敗した投稿', status: 'published', instagram: ig({ status: 'failed' }) }),
      post('p-done', { summary: '出せた投稿', status: 'published', instagram: ig({ status: 'published' }) }),
    ]))
    fixture.retryInstagram.mockResolvedValue({ success: true })

    render(<PostsBoard accountId="acc-1" go={go} />)

    fireEvent.click(await screen.findByRole('button', { name: '投稿「出せた投稿」の操作' }))
    expect(screen.queryByText('Instagram へ再送')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '投稿「失敗した投稿」の操作' }))
    fireEvent.click(screen.getByText('Instagram へ再送'))
    await waitFor(() => expect(fixture.retryInstagram).toHaveBeenCalledWith('acc-1', 'p-failed'))
  })
})

describe('投稿を作る画面の Instagram の区画と画像の欄（★V8-B `U1X7T2`、post-editor-ux.pen）', () => {
  it('登録メディアを閲覧経路で読み、切り取り確認へ進む。画像を選ぶ場所は1つだけ', async () => {
    fixture.igConnection.mockReturnValue(connection('connected'))
    fixture.mediaList.mockResolvedValue({ success: true, data: { items: [registeredImage], total: 1, limit: 20, offset: 0 } })
    fixture.mediaReadContent.mockResolvedValue(new Blob(['image'], { type: 'image/jpeg' }))
    fixture.mediaDownload.mockRejectedValue(new Error('追加の本人確認が必要です'))
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
    const NativeURL = URL
    vi.stubGlobal('URL', class extends NativeURL {
      static createObjectURL() { return 'blob:test-image' }
      static revokeObjectURL() {}
    })

    render(<PostEditor accountId="acc-1" kind="standard" postId={null} go={go} />)
    await screen.findByRole('switch', { name: 'Instagram にも投稿する' })
    const picks = screen.getAllByRole('button', { name: '登録メディアから選択する' })
    expect(picks).toHaveLength(1)
    fireEvent.click(picks[0])
    await screen.findByRole('dialog', { name: 'Google用画像を登録メディアから選ぶ' })
    fireEvent.click(await screen.findByRole('button', { name: '料理写真.jpg を選ぶ' }))
    await waitFor(() => expect(fixture.mediaReadContent).toHaveBeenCalledWith('media-1', 'acc-1'))
    expect(fixture.mediaDownload).not.toHaveBeenCalled()
    expect(await screen.findByRole('dialog', { name: 'Google に出す画像' })).toBeTruthy()
  })

  it('左に本文・画像・設定の順、右に「見え方」。「Instagram にも投稿する」は画像の欄の中に置く', async () => {
    fixture.igConnection.mockReturnValue(connection('connected'))
    render(<PostEditor accountId="acc-1" kind="standard" postId={null} go={go} />)
    const toggle = await screen.findByRole('switch', { name: 'Instagram にも投稿する' })
    const images = document.querySelector('[data-post-images]') as HTMLElement
    expect(document.querySelectorAll('[data-post-images]')).toHaveLength(1)
    expect(images.contains(toggle)).toBe(true)
    expect(images.textContent).toContain('ファイルをドロップしても')
    expect(screen.queryByText('Instagram 用の画像')).toBeNull()
    expect(screen.queryByText('Google ビジネス用の画像')).toBeNull()
    /* 画像の欄は本文のすぐ下。種類・公開方法と「見え方」はその後ろ。 */
    const columns = document.querySelector('[data-post-editor-columns]') as HTMLElement
    const summary = screen.getByLabelText(/本文/)
    expect(columns.contains(summary)).toBe(true)
    expect(summary.compareDocumentPosition(images) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(images.compareDocumentPosition(screen.getByLabelText('公開方法')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(images.compareDocumentPosition(screen.getByText('見え方')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    /* 保存と確認のボタンは下の帯にまとめる。 */
    expect(screen.getByRole('button', { name: '下書きを保存する' })).toBeTruthy()
    expect(screen.getByRole('button', { name: /公開内容を確認する/ })).toBeTruthy()
  })

  it('つないでいるときだけ出し、既定はオン。Instagram 用の文章は［Instagram の文章を変更する］を押したときだけ出す', async () => {
    fixture.igConnection.mockReturnValue(connection('connected'))

    render(<PostEditor accountId="acc-1" kind="standard" postId={null} go={go} />)

    const toggle = await screen.findByRole('switch', { name: 'Instagram にも投稿する' })
    expect((toggle.getAttribute('aria-checked') === 'true')).toBe(true)
    expect(screen.queryByLabelText('Instagram 用の文章（書き換えたいときだけ）')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Instagram の文章を変更する' }))
    expect(screen.getByLabelText('Instagram 用の文章（書き換えたいときだけ）')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Instagram の文章を変更する' })).toBeNull()

    fireEvent.click(toggle)
    await waitFor(() => expect(screen.queryByLabelText('Instagram 用の文章（書き換えたいときだけ）')).toBeNull())
    expect(screen.queryByRole('button', { name: 'Instagram の文章を変更する' })).toBeNull()
  })

  it('つないでいないときは区画そのものを出さない', async () => {
    fixture.igConnection.mockReturnValue(connection('unconfigured'))

    render(<PostEditor accountId="acc-1" kind="standard" postId={null} go={go} />)

    await screen.findByText('投稿を作る')
    expect(screen.queryByRole('switch', { name: 'Instagram にも投稿する' })).toBeNull()
    expect(screen.queryByRole('checkbox', { name: 'Instagram にも投稿する' })).toBeNull()
    expect(screen.queryByText('Instagram 用の画像')).toBeNull()
    expect(screen.queryByText(/Instagram には画像が 1 枚必要です/)).toBeNull()
  })
})

describe('Instagram の送信中（instagram-crosspost-background.pen）', () => {
  afterEach(() => { vi.useRealTimers() })

  it('一覧：送信中の札を出し、再送は出さない。3秒おきに読み直して「済み」に変わったら止める', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    fixture.posts
      .mockResolvedValueOnce(listOf([post('p-1', { summary: '送っている投稿', status: 'published', instagram: ig({ status: 'sending' }) })]))
      .mockResolvedValueOnce(listOf([post('p-1', { summary: '送っている投稿', status: 'published', instagram: ig({ status: 'sending' }) })]))
      .mockResolvedValue(listOf([post('p-1', { summary: '送っている投稿', status: 'published', instagram: ig({ status: 'published' }) })]))

    render(<PostsBoard accountId="acc-1" go={go} />)

    expect(await screen.findByText('Instagram 送信中')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '投稿「送っている投稿」の操作' }))
    expect(screen.queryByText('Instagram へ再送')).toBeNull()
    expect(fixture.posts).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(3000)
    expect(fixture.posts).toHaveBeenCalledTimes(2)
    expect(screen.getByText('Instagram 送信中')).toBeTruthy()

    await vi.advanceTimersByTimeAsync(3000)
    expect(await screen.findByText('Instagram 済み')).toBeTruthy()
    expect(screen.queryByText('Instagram 送信中')).toBeNull()
    expect(fixture.posts).toHaveBeenCalledTimes(3)

    // 送信中が無くなったら、もう読み直さない。
    await vi.advanceTimersByTimeAsync(9000)
    expect(fixture.posts).toHaveBeenCalledTimes(3)
  })

  it('一覧：送信中が終わらなくても、決めた回数で読み直しを止める', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    fixture.posts.mockResolvedValue(listOf([post('p-1', { status: 'published', instagram: ig({ status: 'sending' }) })]))

    render(<PostsBoard accountId="acc-1" go={go} />)

    expect(await screen.findByText('Instagram 送信中')).toBeTruthy()
    await vi.advanceTimersByTimeAsync(3000 * 60)
    expect(fixture.posts).toHaveBeenCalledTimes(1 + 42)
  })

  it('送信後の画面：Instagram の行は「送信中」。読み直して終わると「出しました」に変わる', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const base = { success: true, store: { name: '然カフェ 本店' }, writeEnabled: true, canPublish: true }
    fixture.post
      .mockResolvedValueOnce({ ...base, post: post('p-1', { status: 'published', instagram: ig({ status: 'sending' }) }) })
      .mockResolvedValue({ ...base, post: post('p-1', { status: 'published', instagram: ig({ status: 'published' }) }) })

    render(<PostConfirm accountId="acc-1" id="p-1" go={go} />)

    expect(await screen.findByText('送信中')).toBeTruthy()
    await vi.advanceTimersByTimeAsync(3000)
    expect(await screen.findByText('出しました')).toBeTruthy()
    expect(screen.queryByText('送信中')).toBeNull()
    expect(screen.queryByText('投稿を読み込んでいます')).toBeNull()
  })
})

describe('公開前の確認の Instagram の行（★V8-B `U1X7T2`）', () => {
  it('まだ出していないときは「Google と同時に出します」と伝える', async () => {
    fixture.post.mockResolvedValue({
      success: true,
      post: post('p-1', { instagram: ig({ status: 'none' }) }),
      store: { name: '然カフェ 本店' },
      writeEnabled: true,
      canPublish: true,
    })

    render(<PostConfirm accountId="acc-1" id="p-1" go={go} />)

    expect(await screen.findByText('Google と同時に出します（本文をそのまま使います）')).toBeTruthy()
    expect(screen.getByText('Instagram')).toBeTruthy()
  })

  it('失敗しているときは Google の公開が残っていることと再送の場所を伝える', async () => {
    fixture.post.mockResolvedValue({
      success: true,
      post: post('p-1', { status: 'published', instagram: ig({ status: 'failed', error: '画像を読めませんでした' }) }),
      store: { name: '然カフェ 本店' },
      writeEnabled: true,
      canPublish: true,
    })

    render(<PostConfirm accountId="acc-1" id="p-1" go={go} />)

    expect(await screen.findByText('出せませんでした（再送できます）')).toBeTruthy()
    expect(screen.getByText(/Google への公開はそのまま残っています/)).toBeTruthy()
    expect(screen.getByText(/「Instagram へ再送」でもう一度送れます/)).toBeTruthy()
  })
})

seedIdentity(() => { verifiedStaffRole('owner') })

it.each([{ canPublish: false }, { writeEnabled: false }])('投稿の送信結果が未確認でも送れない時は押せない操作を案内しない %o', async restriction => {
  fixture.post.mockResolvedValue({ post: post('p-1', { status: 'pending_confirm' }), store: { id: 'store', name: '然カフェ 本店' }, writeEnabled: true, canPublish: true, ...restriction })
  render(<PostConfirm accountId="acc-1" id="p-1" go={go} />)
  const notice = await screen.findByText(/前回の送信結果を確認できていません/)
  expect(notice.textContent).toContain('Google側の状態を確認してください。')
  expect(notice.textContent).not.toContain('を押すと')
  expect(fixture.publishPost).not.toHaveBeenCalled()
})

it('Instagram失敗の確認を閲覧のみで開いても、押せない再送操作は案内しない', async () => {
  fixture.post.mockResolvedValue({ post: post('p-1', { status: 'published', instagram: ig({ status: 'failed', error: '画像を読めませんでした' }) }), store: { id: 'store', name: '然カフェ 本店' }, writeEnabled: true, canPublish: false })
  render(<PostConfirm accountId="acc-1" id="p-1" go={go} />)
  const notice = await screen.findByText(/Google への公開はそのまま残っています/)
  expect(notice.textContent).toContain('管理者に確認を依頼してください')
  expect(notice.textContent).not.toContain('「Instagram へ再送」')
  expect(fixture.retryInstagram).not.toHaveBeenCalled()
})

it('Googleの審査で公開されなかった投稿を閲覧のみで見た時は、作り直しを管理者に依頼する', async () => {
  verifiedStaffRole('viewer')
  fixture.post.mockResolvedValue({ post: post('p-1', { status: 'rejected' }), store: { id: 'store', name: '然カフェ 本店' }, writeEnabled: true, canPublish: true })
  render(<PostConfirm accountId="acc-1" id="p-1" go={go} />)
  const notice = await screen.findByText(/Googleの審査で公開されませんでした/)
  expect(notice.textContent).toContain('管理者に内容の確認を依頼してください')
  expect(fixture.publishPost).not.toHaveBeenCalled()
})

describe('投稿の複数枚（2枚目からは Instagram にだけ出す）', () => {
  const extraMedia = [{ mediaId: 'media-2', originalMediaId: null }, { mediaId: 'media-3', originalMediaId: 'media-3-original' }]
  const draft = (instagram: Partial<GooglePostInstagram>) => post('p-1', {
    status: 'draft', media: [{ mediaId: 'media-1', filename: '料理.jpg', sourceUrl: 'https://example.test/media/media-1' }],
    instagram: ig({ mediaId: 'media-1', extraMedia, ...instagram }),
  })

  const sentPayload = () => (fixture.savePost.mock.calls.at(-1) as unknown[]).find((arg) => Boolean(arg && typeof arg === 'object' && 'instagram' in (arg as object))) as { mediaId: string | null; instagram: { mediaId: string | null; extraMedia: unknown } }
  const openDraft = async () => {
    fixture.igConnection.mockReturnValue(connection('connected'))
    fixture.post.mockResolvedValue({ post: draft({}), store: { id: 'store', name: '然カフェ 本店' }, writeEnabled: true, canPublish: true })
    fixture.savePost.mockResolvedValue({ post: draft({}) })
    render(<PostEditor accountId="acc-1" kind="standard" postId="p-1" go={go} />)
    return within(await screen.findByRole('list', { name: '投稿の画像' }))
  }

  it('保存してある画像を横1列に並べ、2枚目を選んで外して保存すると残りだけを送る', async () => {
    const row = await openDraft()
    expect([...screen.getByRole('list', { name: '投稿の画像' }).querySelectorAll('img')].map((node) => node.getAttribute('src'))).toEqual(['https://example.test/media/media-1', 'https://example.test/media/media-2', 'https://example.test/media/media-3'])
    expect(screen.getByText('3 / 10枚')).toBeTruthy()
    fireEvent.click(row.getByRole('button', { name: '2枚目（Instagram）を選ぶ' }))
    fireEvent.click(screen.getByRole('button', { name: '2枚目を外す' }))
    expect(screen.getByText('2 / 10枚')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '下書きを保存する' }))
    await waitFor(() => expect(fixture.savePost).toHaveBeenCalled())
    expect(sentPayload()).toMatchObject({ mediaId: 'media-1', instagram: { mediaId: 'media-1', extraMedia: [{ mediaId: 'media-3', originalMediaId: 'media-3-original' }] } })
  })

  it('下書きを保存したら「下書きを保存しました」と知らせる（12/21 健太の2回目の点検 R10）', async () => {
    render(<ToastHost />)
    await openDraft()
    fireEvent.click(screen.getByRole('button', { name: '下書きを保存する' }))
    await waitFor(() => expect(fixture.savePost).toHaveBeenCalled())
    expect(await screen.findByText('下書きを保存しました')).toBeTruthy()
  })

  /* 1枚目が替わると Google 用（4:3）の切り取りが続けて開く。閉じれば、そのままの画像を使う。 */
  const closeGoogleCrop = async () => {
    const dialog = await screen.findByRole('dialog', { name: 'Google に出す画像' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'キャンセル' }))
  }

  it('1枚目を外すと、2枚目が1枚目（Google と Instagram）になり、Google 用の切り取りが開く', async () => {
    fixture.mediaReadContent.mockResolvedValue(new Blob(['image'], { type: 'image/jpeg' }))
    await openDraft()
    fireEvent.click(screen.getByRole('button', { name: '1枚目を外す' }))
    expect(screen.getByText('2 / 10枚')).toBeTruthy()
    await closeGoogleCrop()
    fireEvent.click(screen.getByRole('button', { name: '下書きを保存する' }))
    await waitFor(() => expect(fixture.savePost).toHaveBeenCalled())
    expect(sentPayload()).toMatchObject({ mediaId: 'media-2', instagram: { mediaId: 'media-2', extraMedia: [{ mediaId: 'media-3', originalMediaId: 'media-3-original' }] } })
  })

  it('3枚目をつまみで先頭へ動かすと、それが1枚目になり、前の1枚目は2枚目になる', async () => {
    fixture.mediaReadContent.mockResolvedValue(new Blob(['image'], { type: 'image/jpeg' }))
    const row = await openDraft()
    fireEvent.click(row.getByRole('button', { name: '3枚目（Instagram）を選ぶ' }))
    fireEvent.keyDown(screen.getByRole('button', { name: /3枚目を並び替え/ }), { key: 'ArrowUp' })
    fireEvent.keyDown(screen.getByRole('button', { name: /2枚目を並び替え/ }), { key: 'ArrowUp' })
    await closeGoogleCrop()
    fireEvent.click(screen.getByRole('button', { name: '下書きを保存する' }))
    await waitFor(() => expect(fixture.savePost).toHaveBeenCalled())
    expect(sentPayload()).toMatchObject({ mediaId: 'media-3', instagram: { mediaId: 'media-3', extraMedia: [{ mediaId: 'media-1' }, { mediaId: 'media-2' }] } })
  })

  it('画像をまとめて選ぶと、切り取りの窓を開かずに足す。使えない画像と10枚を超える分は、理由を出して足さない', async () => {
    autoCrop.mockImplementation(async (file: File) => file)
    fixture.igConnection.mockReturnValue(connection('connected'))
    fixture.post.mockResolvedValue({ post: draft({}), store: { id: 'store', name: '然カフェ 本店' }, writeEnabled: true, canPublish: true })
    fixture.savePost.mockResolvedValue({ post: draft({}) })
    let seq = 0
    fixture.mediaPrepare.mockImplementation(async () => ({ success: true, data: { sessions: [{ id: `up-${++seq}` }] } }))
    fixture.mediaComplete.mockImplementation(async (id: string) => ({ success: true, data: { mediaId: id } }))
    fixture.mediaDetail.mockImplementation(async (id: string) => ({ success: true, data: { item: { id, url: `https://example.test/${id}` } } }))
    const upload = { validate: (file: File) => file.name === '大きい.jpg' ? '10MBを超えています' : '', extractMetadata: async () => ({}), put: async () => 'etag' }
    render(<PostEditor accountId="acc-1" kind="standard" postId="p-1" go={go} mediaUpload={upload as never} />)
    await screen.findByText('3 / 10枚')
    const first = document.querySelector('img[aria-hidden="true"]') as HTMLImageElement
    Object.defineProperty(first, 'naturalWidth', { configurable: true, value: 1080 })
    Object.defineProperty(first, 'naturalHeight', { configurable: true, value: 1350 })
    fireEvent.load(first)
    const names = ['a', '大きい', 'b', 'c', 'd', 'e', 'f', 'g', 'h']
    fireEvent.change(document.querySelector('input[type="file"][multiple]') as HTMLInputElement, { target: { files: names.map((name) => new File(['x'], `${name}.jpg`, { type: 'image/jpeg' })) } })
    expect(await screen.findByText(/1枚は追加できませんでした：大きい\.jpg（10MBを超えています）。画像は合わせて10枚までなので、2枚は追加していません。/)).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByText('9 / 10枚')).toBeTruthy()
    expect(autoCrop.mock.calls.map(([, name, ratio]) => [name, ratio])).toEqual(['a', 'b', 'c', 'd', 'e', 'f'].map((name) => [`${name}.jpg`, 0.8]))
    fireEvent.click(screen.getByRole('button', { name: '下書きを保存する' }))
    await waitFor(() => expect(fixture.savePost).toHaveBeenCalled())
    expect((sentPayload().instagram.extraMedia as { mediaId: string; originalMediaId: string }[]).slice(0, 4)).toEqual([...extraMedia, { mediaId: 'up-2', originalMediaId: 'up-1' }, { mediaId: 'up-4', originalMediaId: 'up-3' }])
  })

  /* 端末から選ぶ・切り取る・登録するまでを通す道具。画像の書き出しだけを見本にする。 */
  const setupUpload = () => {
    let seq = 0
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn(), fillRect: vi.fn() } as unknown as CanvasRenderingContext2D)
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb) => cb(new Blob(['x'], { type: 'image/jpeg' })))
    fixture.mediaReadContent.mockResolvedValue(new Blob(['image'], { type: 'image/jpeg' }))
    fixture.mediaPrepare.mockImplementation(async () => ({ success: true, data: { sessions: [{ id: `up-${++seq}` }] } }))
    fixture.mediaComplete.mockImplementation(async (id: string) => ({ success: true, data: { mediaId: id } }))
    fixture.mediaDetail.mockImplementation(async (id: string) => ({ success: true, data: { item: { id, url: `https://example.test/${id}` } } }))
    return { validate: () => '', extractMetadata: async () => ({}), put: async () => 'etag' }
  }
  const decideCrop = async (name: string | RegExp) => {
    const dialog = await screen.findByRole('dialog', { name })
    const image = dialog.querySelector('[data-crop-canvas] img') as HTMLImageElement
    Object.defineProperty(image, 'naturalWidth', { configurable: true, value: 1600 })
    Object.defineProperty(image, 'naturalHeight', { configurable: true, value: 1200 })
    fireEvent.load(image)
    fireEvent.click(within(dialog).getByRole('button', { name: /^(この画像で決める|次へ（Instagram の画像）)$/ }))
  }

  it('新しい画像は Google 用（1 / 2）→ Instagram 用（2 / 2）と続けて決め、元の画像は1回だけ登録する', async () => {
    fixture.igConnection.mockReturnValue(connection('connected'))
    fixture.createPost.mockResolvedValue({ post: draft({}) })
    render(<PostEditor accountId="acc-1" kind="standard" postId={null} go={go} mediaUpload={setupUpload() as never} />)
    await screen.findByRole('switch', { name: 'Instagram にも投稿する' })
    fireEvent.change(document.querySelector('input[type="file"]') as HTMLInputElement, { target: { files: [new File(['x'], '料理.jpg', { type: 'image/jpeg' })] } })
    expect(await screen.findByText('Google に出す画像（1 / 2）')).toBeTruthy()
    await decideCrop('Google に出す画像')
    expect(await screen.findByText('Instagram に出す画像（2 / 2）')).toBeTruthy()
    await decideCrop('Instagram に出す画像')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(fixture.mediaPrepare).toHaveBeenCalledTimes(3)
  })

  it('Instagram を後からはいにすると、Instagram 用の切り取りが開く', async () => {
    fixture.igConnection.mockReturnValue(connection('connected'))
    render(<PostEditor accountId="acc-1" kind="standard" postId={null} go={go} mediaUpload={setupUpload() as never} />)
    const toggle = await screen.findByRole('switch', { name: 'Instagram にも投稿する' })
    fireEvent.click(toggle)
    fireEvent.change(document.querySelector('input[type="file"]') as HTMLInputElement, { target: { files: [new File(['x'], '料理.jpg', { type: 'image/jpeg' })] } })
    await decideCrop('Google に出す画像')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    fireEvent.click(screen.getByRole('switch', { name: 'Instagram にも投稿する' }))
    expect(await screen.findByRole('dialog', { name: 'Instagram に出す画像' })).toBeTruthy()
  })

  it('選んだ画像と「見え方」は同じ物を指す。外したら1枚目に戻り、調整もその画像に効く', async () => {
    setupUpload()
    const row = await openDraft()
    const shown = () => within(screen.getByRole('region', { name: '投稿の見え方' }))
    fireEvent.click(row.getByRole('button', { name: '2枚目（Instagram）を選ぶ' }))
    expect(shown().getByAltText('Instagram に出る画像（2枚目）').getAttribute('src')).toBe('https://example.test/media/media-2')
    fireEvent.click(screen.getByRole('button', { name: '2枚目を外す' }))
    expect(shown().getByAltText('Instagram に出る画像（1枚目）')).toBeTruthy()
    fireEvent.click(row.getByRole('button', { name: '2枚目（Instagram）を選ぶ' }))
    fireEvent.click(shown().getByRole('button', { name: 'Instagram の画像を調整する' }))
    await waitFor(() => expect(fixture.mediaReadContent).toHaveBeenLastCalledWith('media-3-original', 'acc-1'))
  })

  it('Instagram の1枚目の形を変えたら、2枚目からも元の画像から同じ形に作り直す', async () => {
    autoCrop.mockReset().mockImplementation(async (file: File) => file)
    ratioOf.mockResolvedValue(1)
    const upload = setupUpload()
    fixture.igConnection.mockReturnValue(connection('connected'))
    fixture.post.mockResolvedValue({ post: draft({}), store: { id: 'store', name: '然カフェ 本店' }, writeEnabled: true, canPublish: true })
    render(<PostEditor accountId="acc-1" kind="standard" postId="p-1" go={go} mediaUpload={upload as never} />)
    await screen.findByText('3 / 10枚')
    const first = document.querySelector('img[aria-hidden="true"]') as HTMLImageElement
    Object.defineProperty(first, 'naturalWidth', { configurable: true, value: 1080 })
    Object.defineProperty(first, 'naturalHeight', { configurable: true, value: 1350 })
    fireEvent.load(first)
    fireEvent.click(within(screen.getByRole('group', { name: '見え方の投稿先' })).getByRole('button', { name: 'Instagram' }))
    fireEvent.click(screen.getByRole('button', { name: 'Instagram の画像を調整する' }))
    await decideCrop('Instagram に出す画像')
    await waitFor(() => expect(autoCrop).toHaveBeenCalledTimes(2))
    expect(autoCrop.mock.calls.map(([, , ratio]) => ratio)).toEqual([1, 1])
    expect(fixture.mediaReadContent.mock.calls.slice(-2).map(([id]) => id)).toEqual(['media-2', 'media-3-original'])
  })

  it('Google 用が横長4:3でない画像は、先に調整するよう知らせる', async () => {
    await openDraft()
    const image = screen.getByAltText('Google に出る画像') as HTMLImageElement
    Object.defineProperty(image, 'naturalWidth', { configurable: true, value: 1000 })
    Object.defineProperty(image, 'naturalHeight', { configurable: true, value: 1000 })
    fireEvent.load(image)
    expect(screen.getByText(/横長4:3ではない画像です/)).toBeTruthy()
  })

  it('Instagram にも投稿しないときは、1枚目だけを出す（足す入口は出さない）', async () => {
    fixture.igConnection.mockReturnValue(connection('connected'))
    fixture.post.mockResolvedValue({ post: draft({ enabled: false, extraMedia: [] }), store: { id: 'store', name: '然カフェ 本店' }, writeEnabled: true, canPublish: true })
    render(<PostEditor accountId="acc-1" kind="standard" postId="p-1" go={go} />)
    await screen.findByRole('switch', { name: 'Instagram にも投稿する' })
    expect(screen.getByText('1 / 1枚')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /追加する/ })).toBeNull()
  })
})
