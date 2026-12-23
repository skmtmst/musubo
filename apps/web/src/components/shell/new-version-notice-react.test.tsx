// @vitest-environment happy-dom
/*
 * 新しいバージョンの帯（shell/new-version-notice.tsx）。公開中の /version.json を読み、
 * 開いた時の版と違うときだけ読み込み直しを案内する。取れないときは出さない。
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/* 画面の移動：usePathname は下の nav.path を読み、router.push は nav.go で URL と path を変えて描き直す。 */
const nav = vi.hoisted(() => ({ path: '/friends', listeners: new Set<() => void>(), go: (href: string) => { void href } }))
vi.mock('next/navigation', async () => {
  const React = await import('react')
  return {
    usePathname: () => React.useSyncExternalStore((cb: () => void) => { nav.listeners.add(cb); return () => nav.listeners.delete(cb) }, () => nav.path),
    useRouter: () => ({ push: (href: string) => nav.go(href), replace: (href: string) => nav.go(href), back: () => undefined, prefetch: () => undefined, refresh: () => undefined }),
    useSearchParams: () => new URLSearchParams(),
  }
})

import NewVersionNotice, { AUTO_RELOADED_KEY, NewVersionProvider, VERSION_CHECK_INTERVAL_MS } from './new-version-notice'
import { UNSAVED_ACTION_EVENT } from '@/lib/unsaved-action'
import { useUnsavedGuard } from '@/lib/use-unsaved-guard'
import { UnsavedLeaveDialog } from '@/lib/unsaved-leave-dialog'

const OPENED = 'a'.repeat(40)
const NEWER = 'b'.repeat(40)

let host: HTMLDivElement
let root: Root
let published: () => Promise<Response>
const fetchMock = vi.fn((url: string) => { void url; return published() })
const json = (commit: string) => async () => new Response(JSON.stringify({ git_commit: commit, version: '0.24.0', released_at: '2026-12-08T02:25:25Z' }), { status: 200 })

async function flush() {
  for (let i = 0; i < 4; i += 1) await act(async () => { await Promise.resolve() })
}
const notice = () => host.querySelector('[data-new-version-notice]')
const setHidden = (hidden: boolean) => {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
  document.dispatchEvent(new Event('visibilitychange'))
}

nav.go = (href: string) => {
  const url = new URL(href, window.location.href)
  window.history.pushState(null, '', url.href)
  nav.path = url.pathname
  act(() => { for (const listener of nav.listeners) listener() })
}

/** 見張り（外枠より上）と帯（外枠の中）を組んだ形。 */
function Watched({ buildCommit, reloadTo }: { buildCommit?: string; reloadTo?: (url: string) => void }) {
  return <NewVersionProvider buildCommit={buildCommit} reloadTo={reloadTo}><NewVersionNotice /></NewVersionProvider>
}

/** 入力中の画面。dirty の間は画面の移動を未保存の確認で止める。 */
function DirtyScreen({ dirty }: { dirty: boolean }) {
  const { leaveTarget, confirmLeave, cancelLeave } = useUnsavedGuard({ dirty })
  return <>
    <a href="/broadcasts">一斉配信へ</a>
    <UnsavedLeaveDialog open={leaveTarget !== null} onConfirm={confirmLeave} onCancel={cancelLeave} />
  </>
}

/** /friends にいる間だけ出る入力中の画面（本物と同じく、画面を移ると外れる）。 */
function RoutedDirtyScreen({ dirty }: { dirty: boolean }) {
  const path = React.useSyncExternalStore((cb: () => void) => { nav.listeners.add(cb); return () => nav.listeners.delete(cb) }, () => nav.path)
  return path === '/friends' ? <DirtyScreen dirty={dirty} /> : null
}

beforeEach(() => {
  window.history.replaceState(null, '', '/friends')
  nav.path = '/friends'
  sessionStorage.clear()
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockClear()
  published = json(OPENED)
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('新しいバージョンの帯', () => {
  it('公開中の版が開いた時と同じなら出さない', async () => {
    await act(async () => { root.render(<Watched buildCommit={OPENED} />) })
    await flush()
    expect(fetchMock).toHaveBeenCalledWith('/version.json', expect.objectContaining({ cache: 'no-store' }))
    expect(notice()).toBeNull()
  })

  it('公開中の版が違えば、情報の帯と［読み込み直す］を出す', async () => {
    published = json(NEWER)
    await act(async () => { root.render(<Watched buildCommit={OPENED} />) })
    await flush()
    // 「いつもと違うログイン」の帯と同じ注意の色（頭の丸が黄色）。
    expect(notice()?.getAttribute('data-tone')).toBe('warn')
    // 「いつもと違うログイン」の帯と同じ形：1行目が題、その下に説明。
    expect(notice()?.querySelector('[data-notice-heading]')?.textContent).toBe('要確認：新しいバージョンがあります')
    expect(notice()?.textContent).toContain('画面を読み込み直してください。')
    expect(notice()?.textContent).not.toContain('新しい版')
    expect(Array.from(host.querySelectorAll('button')).some(b => b.textContent === '読み込み直す')).toBe(true)
  })

  it.each([
    ['取れない（通信の失敗）', async () => { throw new TypeError('Failed to fetch') }],
    ['無い（404。本文が版の形でも読まない）', async () => new Response(JSON.stringify({ git_commit: NEWER }), { status: 404 })],
    ['形が違う（unknown）', json('unknown')],
  ])('version.json が%sときは出さない', async (_label, response) => {
    published = response as () => Promise<Response>
    await act(async () => { root.render(<Watched buildCommit={OPENED} />) })
    await flush()
    expect(notice()).toBeNull()
  })

  it('閉じた後は同じ版では出さず、さらに新しいバージョンでまた出す', async () => {
    published = json(NEWER)
    await act(async () => { root.render(<Watched buildCommit={OPENED} />) })
    await flush()
    act(() => { (host.querySelector('[aria-label="通知を閉じる"]') as HTMLButtonElement).click() })
    expect(notice()).toBeNull()
    await act(async () => { vi.advanceTimersByTime(VERSION_CHECK_INTERVAL_MS) })
    await flush()
    expect(notice()).toBeNull()
    published = json('c'.repeat(40))
    await act(async () => { vi.advanceTimersByTime(VERSION_CHECK_INTERVAL_MS) })
    await flush()
    expect(notice()).not.toBeNull()
  })

  it('タブに戻った時に読み直して、配備された版に気づく', async () => {
    await act(async () => { root.render(<Watched buildCommit={OPENED} />) })
    await flush()
    expect(notice()).toBeNull()
    published = json(NEWER)
    act(() => setHidden(true))
    await flush()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    act(() => setHidden(false))
    await flush()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(notice()).not.toBeNull()
  })

  it('5分ごとに読み直す（隠れている間は読まない）', async () => {
    await act(async () => { root.render(<Watched buildCommit={OPENED} />) })
    await flush()
    published = json(NEWER)
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
    await act(async () => { vi.advanceTimersByTime(VERSION_CHECK_INTERVAL_MS) })
    await flush()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
    await act(async () => { vi.advanceTimersByTime(VERSION_CHECK_INTERVAL_MS) })
    await flush()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(notice()).not.toBeNull()
  })

  it('ビルドの版が無い（手元）ときは、最初に読めた版を開いた時の版にする', async () => {
    await act(async () => { root.render(<Watched buildCommit="local" />) })
    await flush()
    expect(notice()).toBeNull()
    published = json(NEWER)
    await act(async () => { vi.advanceTimersByTime(VERSION_CHECK_INTERVAL_MS) })
    await flush()
    expect(notice()).not.toBeNull()
  })

  it('読み込み直しは未保存の確認を通す（入力中の画面が止めたら読み込み直さない）', async () => {
    published = json(NEWER)
    await act(async () => { root.render(<Watched buildCommit={OPENED} />) })
    await flush()
    const held: Array<() => void> = []
    const guard = (event: Event) => { event.preventDefault(); held.push((event as CustomEvent<{ run: () => void }>).detail.run) }
    window.addEventListener(UNSAVED_ACTION_EVENT, guard)
    try {
      const reload = (Array.from(host.querySelectorAll('button')).find(b => b.textContent === '読み込み直す')) as HTMLButtonElement
      act(() => reload.click())
      expect(held).toHaveLength(1)
    } finally {
      window.removeEventListener(UNSAVED_ACTION_EVENT, guard)
    }
  })

  describe('新しいバージョンが分かった後の画面の移動', () => {
    const reloadTo = vi.fn()
    beforeEach(() => reloadTo.mockClear())
    const renderWith = async (dirty = false) => {
      await act(async () => { root.render(<><Watched buildCommit={OPENED} reloadTo={reloadTo} /><RoutedDirtyScreen dirty={dirty} /></>) })
      await flush()
    }

    it('新しいバージョンあり：別の画面へ移ると、移った先の URL で全体を読み込み直す（同じ版では2回目はしない）', async () => {
      published = json(NEWER)
      await renderWith()
      expect(reloadTo).not.toHaveBeenCalled()
      nav.go('/broadcasts?tab=draft')
      expect(reloadTo).toHaveBeenCalledTimes(1)
      expect(reloadTo).toHaveBeenCalledWith(`${window.location.origin}/broadcasts?tab=draft`)
      // 印はページが本当に離れた時に残る。
      expect(sessionStorage.getItem(AUTO_RELOADED_KEY)).toBeNull()
      window.dispatchEvent(new Event('pagehide'))
      expect(sessionStorage.getItem(AUTO_RELOADED_KEY)).toBe(NEWER)
      nav.go('/scenarios')
      expect(reloadTo).toHaveBeenCalledTimes(1)
    })

    it('同じ画面の中（クエリだけの変化）では読み込み直さない', async () => {
      published = json(NEWER)
      await renderWith()
      nav.go('/friends?tab=tags')
      expect(reloadTo).not.toHaveBeenCalled()
    })

    it('未保存の入力があるときは、確認で「保存せずに移る」を選んだ後だけ読み込み直す', async () => {
      published = json(NEWER)
      await renderWith(true)
      const link = Array.from(host.querySelectorAll('a')).find(a => a.textContent === '一斉配信へ')!
      act(() => { link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })) })
      await flush()
      expect(document.body.textContent).toContain('保存していない変更があります')
      expect(reloadTo).not.toHaveBeenCalled()
      expect(nav.path).toBe('/friends')
      const leave = Array.from(document.querySelectorAll('button')).find(b => b.textContent === '保存せずに移る') as HTMLButtonElement
      act(() => leave.click())
      await flush()
      expect(nav.path).toBe('/broadcasts')
      expect(reloadTo).toHaveBeenCalledWith(`${window.location.origin}/broadcasts`)
    })

    it('未保存の確認で「編集を続ける」なら読み込み直さない', async () => {
      published = json(NEWER)
      await renderWith(true)
      const link = Array.from(host.querySelectorAll('a')).find(a => a.textContent === '一斉配信へ')!
      act(() => { link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })) })
      await flush()
      const stay = Array.from(document.querySelectorAll('button')).find(b => b.textContent === '編集を続ける') as HTMLButtonElement
      act(() => stay.click())
      await flush()
      expect(nav.path).toBe('/friends')
      expect(reloadTo).not.toHaveBeenCalled()
    })

    it.each([
      ['新しいバージョンなし', json(OPENED)],
      ['取得失敗', async () => { throw new TypeError('Failed to fetch') }],
    ])('%sなら普通の画面移動のまま', async (_label, response) => {
      published = response as () => Promise<Response>
      await renderWith()
      nav.go('/broadcasts')
      expect(reloadTo).not.toHaveBeenCalled()
    })

    it('再読み込みの後の版が公開中の版と同じなら、帯も再読み込みも止まる', async () => {
      published = json(NEWER)
      sessionStorage.setItem(AUTO_RELOADED_KEY, NEWER)
      await act(async () => { root.render(<Watched buildCommit={NEWER} reloadTo={reloadTo} />) })
      await flush()
      expect(notice()).toBeNull()
      nav.go('/broadcasts')
      expect(reloadTo).not.toHaveBeenCalled()
    })
  })

  it('取得が重なって古い要求の答えが後に届いても、新しいバージョンの案内を消さない', async () => {
    const pending: Array<(commit: string) => void> = []
    published = () => new Promise<Response>((resolve) => { pending.push((commit) => resolve(new Response(JSON.stringify({ git_commit: commit }), { status: 200 }))) })
    await act(async () => { root.render(<Watched buildCommit={OPENED} />) })
    act(() => setHidden(true))
    act(() => setHidden(false))
    expect(pending).toHaveLength(2)
    await act(async () => { pending[1](NEWER) })
    await flush()
    expect(notice()).not.toBeNull()
    await act(async () => { pending[0](OPENED) })
    await flush()
    expect(notice()).not.toBeNull()
  })

  it('再読み込みの印を残せない（sessionStorage が使えない）ときは、自動の再読み込みをせず帯の案内だけにする', async () => {
    const reloadTo = vi.fn()
    const denied = () => { throw new DOMException('denied', 'SecurityError') }
    vi.stubGlobal('sessionStorage', { getItem: denied, setItem: denied, removeItem: denied, clear: denied, key: denied, length: 0 })
    try {
      published = json(NEWER)
      await act(async () => { root.render(<Watched buildCommit={OPENED} reloadTo={reloadTo} />) })
      await flush()
      nav.go('/broadcasts')
      nav.go('/scenarios')
      expect(reloadTo).not.toHaveBeenCalled()
      expect(notice()).not.toBeNull()
    } finally {
      vi.unstubAllGlobals()
      vi.stubGlobal('fetch', fetchMock)
    }
  })


  it('読み込みを待っている間に続けて別の画面へ移っても、読み込み直しは1回だけ始める', async () => {
    const reloadTo = vi.fn()
    published = json(NEWER)
    await act(async () => { root.render(<Watched buildCommit={OPENED} reloadTo={reloadTo} />) })
    await flush()
    nav.go('/broadcasts')
    nav.go('/scenarios')
    nav.go('/tags')
    expect(reloadTo).toHaveBeenCalledTimes(1)
    expect(reloadTo).toHaveBeenCalledWith(`${window.location.origin}/broadcasts`)
  })

  it('確認で「保存せずに移る」を選び、読み込みの応答待ちの間にもう一度移っても、読み込み直しは1回だけ（ブラウザの離脱確認の合図では戻さない）', async () => {
    // 本物と同じく、離脱確認を出す要求（preventDefault）をする聞き手が先にいる形にする。
    const preventing = (event: Event) => event.preventDefault()
    window.addEventListener('beforeunload', preventing)
    try {
      const reloadTo = vi.fn()
      published = json(NEWER)
      await act(async () => { root.render(<><Watched buildCommit={OPENED} reloadTo={reloadTo} /><RoutedDirtyScreen dirty /></>) })
      await flush()
      const link = Array.from(host.querySelectorAll('a')).find(a => a.textContent === '一斉配信へ')!
      act(() => { link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })) })
      await flush()
      act(() => (Array.from(document.querySelectorAll('button')).find(b => b.textContent === '保存せずに移る') as HTMLButtonElement).click())
      await flush()
      expect(reloadTo).toHaveBeenCalledTimes(1)
      // 離脱確認を出す要求（preventDefault）が来ても、取り消しとは扱わない（「移動する」を選んだかは分からない）。
      window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
      nav.go('/scenarios')
      nav.go('/tags')
      expect(reloadTo).toHaveBeenCalledTimes(1)
    } finally {
      window.removeEventListener('beforeunload', preventing)
    }
  })

  it('移った後も入力が残っている時は、始める前にアプリの確認を出す。取り消せば始めず、次の移動でまた確認し、移るを選べば1回だけ', async () => {
    const reloadTo = vi.fn()
    published = json(NEWER)
    await act(async () => { root.render(<><Watched buildCommit={OPENED} reloadTo={reloadTo} /><DirtyScreen dirty /></>) })
    await flush()
    nav.go('/broadcasts')
    await flush()
    expect(document.body.textContent).toContain('保存していない変更があります')
    expect(reloadTo).not.toHaveBeenCalled()
    act(() => (Array.from(document.querySelectorAll('button')).find(b => b.textContent === '編集を続ける') as HTMLButtonElement).click())
    await flush()
    expect(reloadTo).not.toHaveBeenCalled()
    nav.go('/scenarios')
    await flush()
    expect(document.body.textContent).toContain('保存していない変更があります')
    act(() => (Array.from(document.querySelectorAll('button')).find(b => b.textContent === '保存せずに移る') as HTMLButtonElement).click())
    await flush()
    expect(reloadTo).toHaveBeenCalledTimes(1)
    expect(reloadTo).toHaveBeenCalledWith(`${window.location.origin}/scenarios`)
    nav.go('/tags')
    await flush()
    expect(reloadTo).toHaveBeenCalledTimes(1)
  })

  it('外枠をまたぐ移動（店・統括の外枠⇔運営の外枠で帯が作り直される）でも読み込み直す', async () => {
    const reloadTo = vi.fn()
    const StoreFrame = () => <section data-frame="store"><NewVersionNotice /></section>
    const OpsFrame = () => <main data-frame="ops"><NewVersionNotice /></main>
    function Frames() {
      const path = React.useSyncExternalStore((cb: () => void) => { nav.listeners.add(cb); return () => nav.listeners.delete(cb) }, () => nav.path)
      return path.startsWith('/ops') ? <OpsFrame /> : <StoreFrame />
    }
    published = json(NEWER)
    await act(async () => { root.render(<NewVersionProvider buildCommit={OPENED} reloadTo={reloadTo}><Frames /></NewVersionProvider>) })
    await flush()
    expect(host.querySelector('[data-frame="store"] [data-new-version-notice]')).not.toBeNull()
    nav.go('/ops/tenants')
    expect(reloadTo).toHaveBeenCalledWith(`${window.location.origin}/ops/tenants`)
    expect(host.querySelector('[data-frame="ops"] [data-new-version-notice]')).not.toBeNull()
  })

  it('ログインなど外枠の無い画面からの移動では読み込み直さない', async () => {
    const reloadTo = vi.fn()
    window.history.replaceState(null, '', '/login')
    nav.path = '/login'
    published = json(NEWER)
    await act(async () => { root.render(<Watched buildCommit={OPENED} reloadTo={reloadTo} />) })
    await flush()
    nav.go('/friends')
    expect(reloadTo).not.toHaveBeenCalled()
  })

  it('見張りが無い所では帯は何も出さない', async () => {
    await act(async () => { root.render(<NewVersionNotice />) })
    await flush()
    expect(notice()).toBeNull()
  })
})
