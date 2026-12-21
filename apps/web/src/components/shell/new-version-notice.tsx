'use client'

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { usePathname } from 'next/navigation'
import Notice from '@/components/shared/notice'
import Button from '@/components/shared/button'
import { requestUnsavedAction } from '@/lib/unsaved-action'
import { commitOf, fetchPublishedCommit } from '@/lib/published-version'
import { isPublicAuthPath } from '@/lib/auth-email'

/** 公開中の版を読み直す間隔。開いたままの画面が古いまま操作されないようにする。 */
export const VERSION_CHECK_INTERVAL_MS = 5 * 60 * 1000
/** 帯の題と説明（「いつもと違うログイン」の帯と同じ、注意の色・太字の題＋説明の形。題の頭の「要確認：」は Notice が付ける）。 */
export const NEW_VERSION_HEADING = '新しいバージョンがあります'
export const NEW_VERSION_DESCRIPTION = '画面を読み込み直してください。'
/** 自動の再読み込みを済ませた版。再読み込みの後も同じ版が新しいと出るとき、繰り返さないための印。 */
export const AUTO_RELOADED_KEY = 'musubo:auto-reloaded-for'

function alreadyReloadedFor(commit: string): boolean {
  try { return sessionStorage.getItem(AUTO_RELOADED_KEY) === commit } catch { return false }
}
/** 印を残せる環境か。残せない環境では自動の再読み込みをしない（同じ版のために繰り返すおそれがある）。 */
function canRemember(): boolean {
  try {
    const previous = sessionStorage.getItem(AUTO_RELOADED_KEY)
    sessionStorage.setItem(AUTO_RELOADED_KEY, previous ?? '')
    if (previous === null) sessionStorage.removeItem(AUTO_RELOADED_KEY)
    return true
  } catch {
    return false
  }
}
function rememberReloadFor(commit: string) {
  try { sessionStorage.setItem(AUTO_RELOADED_KEY, commit) } catch { /* canRemember で確かめ済み */ }
}

/** 外枠の付く画面か。ログイン・2要素認証の設定などから移る時は読み込み直さない。 */
function framedPath(pathname: string | null): boolean {
  return Boolean(pathname) && !isPublicAuthPath(pathname) && pathname !== '/ops/two-factor'
}

type NewVersionState = { latest: string | null; dismissed: string | null; dismiss: () => void }
const NewVersionContext = createContext<NewVersionState | null>(null)

/**
 * 新しいバージョンの見張り。店・統括の外枠と運営の外枠より上（AppShell）に1つだけ置き、
 * 外枠をまたぐ移動でも、見つけた版と移る前の道を失わない。外枠の帯は表示だけ。
 *
 * 静的書き出しの管理画面は、読み込み直すまで開いた時のプログラムを使い続ける。
 * 開いている間は5分ごとと、タブに戻った時に /version.json を読み、開いた時の版
 *（ビルドに埋めた git の SHA。手元などで無いときは最初に読めた版）と違えば新しいバージョンとする。
 * 取れないときは何もしない。
 *
 * 新しいバージョンがあると分かった後、アプリの中で別の画面へ移ったら（左メニュー・リンク・
 * router.push・戻る）、移った先の URL でページ全体を読み込み直す。画面の移動は未保存の
 * 確認を通った後にしか起きないので、入力の途中で消すことはない。同じ画面の中（クエリ・
 * hash だけの変化）では読み込み直さない。
 * - 始める前にアプリの未保存の確認を通す。取り消すと始めず、次の移動でまた試す。
 * - 始めたら「処理中」にして、待っている間の移動で重ねて始めない（ページが離れるまで戻さない）。
 * - 同じ版のために2回は読み込み直さない（ページが離れた時に sessionStorage へ印を残す）。
 *   印を残せない環境では自動の再読み込みはせず、帯の案内だけにする。
 */
export function NewVersionProvider({
  children,
  buildCommit = process.env.APP_COMMIT_SHA_FULL,
  reloadTo = (url: string) => window.location.assign(url),
}: { children: ReactNode; buildCommit?: string; reloadTo?: (url: string) => void }) {
  const pathname = usePathname()
  const lastPathname = useRef(pathname)
  const baseline = useRef<string | null>(commitOf(buildCommit))
  const [latest, setLatest] = useState<string | null>(null)
  const [dismissed, setDismissed] = useState<string | null>(null)
  const reloading = useRef(false)

  // 初回・定期・タブ復帰の取得が重なっても、最後に始めた取得の答えだけを使う（古い答えで消さない）。
  const requestSeq = useRef(0)
  const check = useCallback(async () => {
    const seq = ++requestSeq.current
    const published = await fetchPublishedCommit()
    if (seq !== requestSeq.current || !published) return
    if (!baseline.current) { baseline.current = published; return }
    setLatest(published === baseline.current ? null : published)
  }, [])

  useEffect(() => {
    void check()
    const timer = window.setInterval(() => { if (!document.hidden) void check() }, VERSION_CHECK_INTERVAL_MS)
    const onVisible = () => { if (!document.hidden) void check() }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [check])

  /*
   * 画面を移ったら、移った先の URL で読み込み直す。
   * 移る前の画面の後片づけ（未保存の確認の取り外し）が済んだ後に動くよう、描いた後の効果で見る。
   * 始める前にアプリの未保存の確認を通す（残っている入力がある時だけ確認の窓が出る）。
   * 「移る」を選ぶと確認が外れるので、ブラウザの離脱確認は出ない。取り消すと始めない。
   * 始めたら「処理中」にして、読み込みを待っている間の移動で重ねて始めない（ページが離れるまで戻さない）。
   */
  useEffect(() => {
    const from = lastPathname.current
    if (pathname === from) return
    lastPathname.current = pathname
    if (!latest || reloading.current || !framedPath(from) || !framedPath(pathname)) return
    if (alreadyReloadedFor(latest) || !canRemember()) return
    const commit = latest
    requestUnsavedAction(() => {
      if (reloading.current) return
      reloading.current = true
      // 同じ版で2回はしない印は、ページが本当に離れた時に残す。
      window.addEventListener('pagehide', () => rememberReloadFor(commit), { once: true })
      reloadTo(window.location.href)
    })
  }, [pathname, latest, reloadTo])

  const dismiss = useCallback(() => setDismissed(latest), [latest])
  const value = useMemo(() => ({ latest, dismissed, dismiss }), [latest, dismissed, dismiss])
  return <NewVersionContext.Provider value={value}>{children}</NewVersionContext.Provider>
}

/**
 * 新しいバージョンの帯（表示だけ）。見張りは上の NewVersionProvider が持つ。
 * ［×］で閉じた版の間は出さない。［読み込み直す］は、入力中の画面では未保存の確認を通す。
 */
export default function NewVersionNotice({ className }: { className?: string }) {
  const state = useContext(NewVersionContext)
  if (!state?.latest || state.latest === state.dismissed) return null
  return (
    <Notice
      className={className}
      tone="warn"
      heading={NEW_VERSION_HEADING}
      message={NEW_VERSION_DESCRIPTION}
      data-new-version-notice=""
      action={<Button type="button" onClick={() => requestUnsavedAction(() => window.location.reload())}>読み込み直す</Button>}
      onClose={state.dismiss}
    />
  )
}
