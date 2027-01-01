'use client'

import { useFeatureAccess } from '@/lib/use-feature-access'
import { usePermissionAccess } from '@/lib/use-feature-access'
import { PageTitle } from '@/components/templates/page-frame'

import { Suspense, useCallback, useEffect, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { CheckCircle2 } from 'lucide-react'
import type { Webinar, WebinarEditor } from '@/lib/api'
import { webinarApi, ApiError } from '@/lib/api'
import { usePageTitle } from '@/components/shell/page-chrome'
import Button from '@/components/shared/button'
import Card from '@/components/shared/card'
import { useInAppNavigate } from '@/components/shared/list-navigation'
import ListState from '@/components/shared/list-state'
import TargetMissing from '@/components/shared/target-missing'
import NoteBar from '@/components/shared/note-bar'
import StatusBadge from '@/components/shared/status-badge'
import { useAccount } from '@/contexts/account-context'
import { publicationStateLabel } from '@/components/webinars/publication-label'
import { webinarErrorText } from '@/components/webinars/webinar-error-text'
import { formatNumber } from '@/lib/format'
import { statusLabel } from '@/lib/status-labels'

type PublishedWebinar = Webinar & {
  publicationState?: 'period' | 'always' | 'scheduled' | 'ended' | 'unset' | null
  publicationStartsAt?: string | null
  publicationEndsAt?: string | null
}

function publicationWindow(webinar: PublishedWebinar): string {
  /* 5枝の決まりは共有(`components/webinars/publication-label`)。ここは完了画面だけの落としどころ。 */
  const shared = publicationStateLabel(webinar.publicationState, webinar.publicationStartsAt, webinar.publicationEndsAt)
  if (shared !== null) return shared
  const dailyTime = webinar.schedule.find((rule) => rule.type === 'daily')?.time
  return dailyTime ? `毎日 ${dailyTime}` : '—（公開期間は未接続）'
}

function PublishedWebinarContent() {
  const navigate = useInAppNavigate()
  usePageTitle('ウェビナー・公開完了')
  const id = useSearchParams().get('id')
  const { accounts, loading: accountsLoading } = useAccount()
  const [webinar, setWebinar] = useState<Webinar | null>(null)
  const [editor, setEditor] = useState<WebinarEditor | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  /** 404・空で見つからないとき。取得の失敗（error）とは分ける。 */
  const [missing, setMissing] = useState(false)
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  /* W158：この画面で公開を止めた。口が返した状態（下書き）を出し、「稼働中」「公開を一時停止」を残さない。 */
  const [pausedHere, setPausedHere] = useState(false)
  /*
   * D001: 一時停止・通知テスト・複製の口は owner/admin だけ（Worker の
   * requireRole とそろえる）。閲覧だけの担当者には押せる口を出さず、
   * 理由を添える（テンプレート詳細 N-144 と同じ出し分け）。
   * 読み取り（GET）は staff も通るので、編集画面への行き来は残す。
   */
  const canMutateWebinars = useFeatureAccess('webinars')

  const load = useCallback(async () => {
    if (!id) {
      setError('公開したウェビナーを特定できませんでした。時間をおいて、もう一度お試しください。')
      setLoading(false)
      return
    }
    setLoading(true)
    setError('')
    setMissing(false)
    try {
      const [response, editorResponse] = await Promise.all([webinarApi.get(id), webinarApi.editor(id)])
      setWebinar(response.data)
      setEditor(editorResponse.data)
    } catch (caught) {
      setWebinar(null)
      if (caught instanceof ApiError && caught.status === 404) {
        setMissing(true)
        setError('')
      } else {
        setError('公開結果を表示できませんでした。通信を確認して、もう一度お試しください。')
      }
    } finally {
      setLoading(false)
    }
  }, [id])

  useEffect(() => {
    void load()
  }, [load])

  if (loading) {
    return <ListState kind="loading" title="公開結果を確認しています" />
  }

  /*
    U098: 対象未指定のとき「もう一度読み込む」は同じ失敗を繰り返すだけ。
    一覧へ戻す。通信失敗のときだけ再読み込みを主操作にする。
  */
  if (!id) {
    return (
      <TargetMissing
        kind="unspecified"
        title="確認するウェビナーが指定されていません"
        description="一覧から公開したウェビナーを選び直してください。"
        backHref="/webinars"
        backLabel="ウェビナー一覧へ戻る"
      />
    )
  }

  if (missing || (!error && (!webinar || !editor))) {
    return (
      <TargetMissing
        kind="not-found"
        title="このウェビナーは見つかりません"
        description="公開したウェビナーが見つかりませんでした。削除されたか、一覧から選び直してください。"
        backHref="/webinars"
        backLabel="ウェビナー一覧へ戻る"
      />
    )
  }

  if (error || !webinar || !editor) {
    return (
      <TargetMissing
        kind="error"
        title="公開結果を表示できませんでした"
        description="通信が切れたか、サーバが応えませんでした。しばらくしてから、もう一度読み込んでください。"
        onRetry={() => void load()}
      />
    )
  }

  if (webinar.status !== 'active' && !pausedHere) {
    return (
      <ListState
        kind="error"
        title="公開状態を確認できませんでした"
        description="このウェビナーは公開中ではありません。編集画面で状態を確認してください。"
        action={<Button href={`/webinars/edit?id=${encodeURIComponent(webinar.id)}`}>編集画面へ戻る</Button>}
      />
    )
  }

  const webinarAccount = accounts.find((account) => account.id === webinar.accountId)
  const publicUrl = webinarAccount?.liffId ? editor.publicPage.url : null
  const publicPageUnavailable = accountsLoading
    ? 'LINE公式アカウントを確認しています。'
    : 'LIFF IDを確認できないため、公開ページを表示できません。'
  const publicPeriod = publicationWindow(webinar as PublishedWebinar)
  const run = async (action: 'pause' | 'test' | 'duplicate') => {
    if (!id || busy) return
    setBusy(true)
    setNotice('')
    try {
      if (action === 'pause') {
        const response = await webinarApi.pause(id, editor.version)
        if (response?.data) setWebinar(response.data)
        setPausedHere(true)
        setNotice('公開を止めました。いまは下書きです。編集画面から内容を確かめて、もう一度公開できます。')
      } else if (action === 'test') {
        const response = await webinarApi.testNotifications(id)
        setNotice(`通知テスト: 成功 ${formatNumber(response.data.sent)}件・失敗 ${formatNumber(response.data.failed)}件`)
      } else {
        const response = await webinarApi.duplicate(id, editor.version)
        navigate(`/webinars/edit?id=${encodeURIComponent(response.data.id)}`)
      }
    } catch (cause) {
      setNotice(webinarErrorText(cause, '操作を完了できませんでした。'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div data-design-node="TimXl" className="mx-auto max-w-[1600px] space-y-4 px-6 pb-12 pt-4">
      <div className="flex flex-wrap items-center justify-between gap-3"><span /><Button href="/webinars">ウェビナー一覧へ</Button></div>
      <ol className="grid grid-cols-2 gap-2 py-2 sm:grid-cols-5">{['基本設定', '動画', '案内ボタン・フォーム', '通知', '確認'].map((label, index) => <li key={label} className="text-ink flex items-center gap-2 px-3 py-2 text-xs font-semibold"><span className="bg-accent-deep text-on-accent flex h-7 w-7 items-center justify-center rounded-pill">✓</span><span><span className="text-accent-deep block text-nano">STEP {index + 1}</span>{label}</span></li>)}</ol>
      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_390px]">
        <Card padding="spacious">
          <div className="text-center"><CheckCircle2 className="mx-auto text-accent-deep" size={40} aria-hidden="true" /><PageTitle className="text-ink mt-5 text-2xl font-bold">{pausedHere ? '公開を止めました' : '公開しました'}</PageTitle><p className="text-ink-secondary mt-3 text-sm">{pausedHere ? 'いまは下書きです。友だちはこのウェビナーを視聴できません。' : '申込・配信条件に合う友だちが、このウェビナーを視聴できます。'}</p></div>
          <dl className="border-hairline divide-hairline mx-auto mt-6 max-w-3xl divide-y rounded-control border">{[
            ['ウェビナー名', webinar.title], ['対象', editor.viewingCondition.label], ['公開期間', publicPeriod], ['公開URL', publicUrl ?? '—（LIFF ID未設定）'], ['状態', pausedHere ? `${statusLabel('stopped')}（${statusLabel('draft')}）` : statusLabel('published')],
          ].map(([label, value]) => <div key={label} className="flex flex-wrap items-baseline justify-between gap-3 px-4 py-4"><dt className="text-ink-faint text-xs font-semibold">{label}</dt><dd className="text-ink max-w-[70%] truncate text-sm font-semibold" title={value}>{value}</dd></div>)}</dl>
          <div className="mx-auto mt-4 max-w-3xl space-y-3"><NoteBar>申込通知・動画配信・リマインド・相談予約の失敗は、運用者通知と要対応で確認できます。</NoteBar>{!publicUrl ? <NoteBar>{editor.publicPage.unavailableReason ?? publicPageUnavailable}</NoteBar> : null}{notice ? <NoteBar>{notice}</NoteBar> : null}</div>
          <div className="mt-5 flex flex-wrap justify-center gap-3"><Button href="/webinars">ウェビナー一覧へ</Button><Button variant="primary" href={`/webinars/edit?id=${encodeURIComponent(webinar.id)}&pane=participants`}>参加状況を確認</Button>{publicUrl ? <Button href={publicUrl} target="_blank" rel="noreferrer">公開ページを見る</Button> : null}</div>
        </Card>
        <aside className="space-y-4">
          <section className="border-hairline bg-canvas rounded-card border p-5 shadow-card-surface"><h2 className="text-ink font-bold">次にできること</h2><p className="text-ink-faint mt-1 text-xs">公開中でも下書き版を作り、安全に内容を変更できます。</p><div className="mt-4 grid gap-2">{canMutateWebinars && !pausedHere ? <Button disabled={busy} onClick={() => void run('pause')}>公開を一時停止</Button> : null}<Button href={`/webinars/edit?id=${encodeURIComponent(webinar.id)}`}>ウェビナーを編集</Button>{canMutateWebinars ? <Button disabled={busy} onClick={() => void run('test')}>通知をテスト</Button> : null}{canMutateWebinars ? <Button disabled={busy} onClick={() => void run('duplicate')}>ウェビナーを複製して作る</Button> : null}{canMutateWebinars ? null : <p className="text-ink-secondary text-xs">公開の変更（停止・通知テスト・複製）はオーナーか管理者が行います。必要なときは依頼してください。</p>}</div></section>
          <section className="border-hairline bg-canvas rounded-card border p-5 shadow-card-surface"><h2 className="text-ink font-bold">監視中</h2><p className="text-ink-faint mt-1 text-xs">問題が起きた場合だけ表示します。</p><div className="mt-4 space-y-3">{[
            ['通知失敗', editor.monitoring.notificationFailures],
            ['申込重複', editor.monitoring.duplicateRegistrations],
            ['視聴履歴の取得失敗', editor.monitoring.viewSegmentFailures],
            ['個別相談連携失敗', editor.monitoring.actionFailures],
          ].map(([label, count]) => <div key={String(label)} className="text-ink-secondary flex justify-between text-sm"><span>{label}</span>{Number(count) > 0 ? <StatusBadge tone="danger" size="compact">{`${Number(count)}件`}</StatusBadge> : <span className="text-ink">0件</span>}</div>)}</div></section>
        </aside>
      </div>
    </div>
  )
}

export default function PublishedWebinarPage() {
  return (
    <Suspense fallback={<ListState kind="loading" title="公開結果を確認しています" />}>
      <PublishedWebinarContent />
    </Suspense>
  )
}
