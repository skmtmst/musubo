'use client'

/*
 * 選んだ画像をアカウントへ配る窓（Pen hq-distribute-popup：バナー v02 p63hvN）。
 * テンプレートと同じ窓の中を「選ぶ → 確かめる → 配る → 結果」と切り替える。
 * 配り済みの画像は送らない。アカウントごとに配り、失敗したアカウントだけをやり直せる。
 */
import { useRef, useState } from 'react'
import { ArrowLeft, Check, Send } from 'lucide-react'
import Button from '@/components/shared/button'
import Notice from '@/components/shared/notice'
import FolderSelect, { folderById } from '@/components/shared/folder-select'
import { formatNumber } from '@/lib/format'
import type { BulkRunner } from '@/components/shared/bulk-runner'
import { BULK_CHANGED_NOTICE, BULK_MISSING_REASON } from '@/components/shared/bulk-scope'
import type { BannerImage } from '@/lib/hq-banners'
import { DistributionFolderPanel, accountsInFolder, distributionFolderRows, type useDistributionFolders } from '@/v8/hq-templates/public/distribution-accounts/index'
import { ChooseStep, DistributionWindow, PlanStep, ResultStep, RetryIcon, RunStep, type DistributionWindowStep, type OutcomeRow, type WindowAccount } from '@/v8/hq-templates/public/distribution-window/index'

type Target = { id: string; name: string }
/** stopped は、途中で止まって配っていない枚数。 */
type AccountResult = { accountId: string; sent: number; failed: number; reason: string; missing: number; stopped: number }
type Stage = 'pick' | 'confirm' | 'result'

/** このアカウントへまだ配っていない画像。配り済みの画像は送らない。 */
export function imagesToDeliver<T extends Pick<BannerImage, 'id' | 'deliveredAccountIds'>>(images: T[], accountId: string): T[] {
  return images.filter((image) => !image.deliveredAccountIds.includes(accountId))
}

export function deliverPlanText(total: number, pending: number, unit = '枚'): string {
  if (pending === 0) return `配るものはありません（${formatNumber(total)}${unit}とも配り済み）`
  return pending === total ? `${formatNumber(pending)}${unit}を配る` : `${formatNumber(pending)}${unit}を配る（${formatNumber(total - pending)}${unit}は配り済み）`
}

/** 配る窓の言葉。既定はバナー生成（画像・枚）。統括の登録メディアは「もの・件」。 */
export interface DistributionWording {
  /** 「配る画像：3枚」の「画像」。 */
  subject: string
  unit: string
  /** 確かめる段と結果に出す、配った先の置き場。 */
  destination: string
}
const BANNER_WORDING: DistributionWording = { subject: '画像', unit: '枚', destination: '登録メディアの「02_バナー」' }

type DistributableItem = Pick<BannerImage, 'id' | 'deliveredAccountIds'>

export function BannerDistributionV8<T extends DistributableItem = BannerImage>({ projectName, images, runner, accounts, accountsFailed, folders, filter, onFilter, deliverImage, failureMessage, onClose, wording = BANNER_WORDING }: {
  projectName: string
  /** 配る画像（選んだ画像）。配るたびに親が最新の配布先へ置き換える。 */
  images: T[]
  /**
   * 書き込みは共通の実行の仕組みを通す。候補は親が今選んでいて配れる画像（images と同じ物）。
   * 1枚ごとに「今も選ばれているか・条件と権限が同じか」を見て、外れた画像は送らない。
   */
  runner: BulkRunner<T>
  wording?: DistributionWording
  accounts: Target[]
  accountsFailed: boolean
  folders: ReturnType<typeof useDistributionFolders>
  filter: string; onFilter: (id: string) => void
  /** 1枚を、渡したアカウントへ配る。失敗は投げる。 */
  deliverImage: (image: T, accountIds: string[]) => Promise<void>
  failureMessage: (caught: unknown) => string
  /** 閉じる。配り終えた画像の番号を渡す（親が選択から外す）。 */
  onClose: (deliveredImageIds: string[]) => void
}) {
  const [selected, setSelected] = useState<string[]>([])
  const [search, setSearch] = useState('')
  const [stage, setStage] = useState<Stage>('pick')
  const [busy, setBusy] = useState(false)
  /** 配っている間の、アカウントごとの結果（配り終えた行だけ入る）と、今配っているアカウント。 */
  const [running, setRunning] = useState<{ ids: string[]; done: Map<string, AccountResult>; current: string | null } | null>(null)
  const [results, setResults] = useState<AccountResult[] | null>(null)
  /** 配り始めた時点の枚数。配っている間は、行をこの数のまま出す。 */
  const [planned, setPlanned] = useState<Record<string, number> | null>(null)
  const lock = useRef(false)
  /** 確かめる段に入った時の画像。配る直前に今の選択と照らす。 */
  const confirmedIds = useRef<string[]>([])
  const [notice, setNotice] = useState<string | null>(null)
  const delivered = useRef(new Set<string>())
  /** 画像ごとに、まだ配れていないアカウント。空になった画像だけ選択から外す。 */
  const failedImages = useRef(new Map<string, Set<string>>())

  const total = images.length
  const { subject, unit, destination } = wording
  const title = `アカウントへ配る：${projectName}（${formatNumber(total)}${unit}）`
  const pendingCount = (accountId: string) => imagesToDeliver(images, accountId).length
  const chosen = accounts.filter((account) => selected.includes(account.id))
  const nothingToSend = chosen.every((account) => pendingCount(account.id) === 0)
  const failures = results?.filter((row) => row.failed > 0 || row.stopped > 0) ?? []
  const succeeded = results?.filter((row) => row.failed === 0 && row.stopped === 0) ?? []
  const toSend = (accountId: string) => planned?.[accountId] ?? pendingCount(accountId)
  const totalToSend = chosen.reduce((sum, account) => sum + toSend(account.id), 0)
  const membership = folders.membership
  const accountOf = (id: string): WindowAccount => ({ id, name: accounts.find((account) => account.id === id)?.name ?? id, folder: membership?.get(id)?.folder })

  const close = () => { if (!busy) onClose([...delivered.current].filter((id) => !failedImages.current.get(id)?.size)) }

  const run = async (accountIds: string[], kind: 'first' | 'retry') => {
    if (lock.current || accountIds.length === 0 || runner.blocked) return
    if (kind === 'first') {
      const now = runner.verify(confirmedIds.current)
      if (!now.same) { confirmedIds.current = now.ids; setNotice(BULK_CHANGED_NOTICE); return }
    }
    setNotice(null)
    lock.current = true
    setPlanned(Object.fromEntries(accountIds.map((accountId) => [accountId, pendingCount(accountId)])))
    setBusy(true)
    const done = new Map<string, AccountResult>()
    setRunning({ ids: accountIds, done, current: accountIds[0] })
    try {
      for (const accountId of accountIds) {
        setRunning({ ids: accountIds, done: new Map(done), current: accountId })
        const row: AccountResult = { accountId, sent: 0, failed: 0, reason: '', missing: 0, stopped: 0 }
        const ids = imagesToDeliver(images, accountId).map(image => image.id)
        const out = await runner.each(ids, async (image) => {
          await deliverImage(image, [accountId])
          delivered.current.add(image.id)
          failedImages.current.get(image.id)?.delete(accountId)
        }, { applies: image => !image.deliveredAccountIds.includes(accountId) })
        /*
          始められない・途中で条件や権限が変わった：残りのアカウントへは配らない（止めた知らせは仕組みが出す）。
          成功とは出さず、配っていない枚数をアカウントごとに残す。
        */
        if (!out || out.interrupted) {
          row.sent = out?.succeeded.length ?? 0
          row.missing = out?.missing.length ?? 0
          row.stopped = ids.length - row.sent - row.missing - (out?.failed.length ?? 0)
          row.failed = out?.failed.length ?? 0
          if (row.failed > 0) row.reason = failureMessage(out!.failed[0].cause)
          done.set(accountId, row)
          for (const rest of accountIds.slice(accountIds.indexOf(accountId) + 1)) {
            done.set(rest, { accountId: rest, sent: 0, failed: 0, reason: '', missing: 0, stopped: pendingCount(rest) })
          }
          break
        }
        row.sent = out.succeeded.length
        row.missing = out.missing.length
        for (const { row: image, cause } of out.failed) {
          row.failed += 1
          row.reason = failureMessage(cause)
          const failed = failedImages.current.get(image.id) ?? new Set<string>()
          failed.add(accountId)
          failedImages.current.set(image.id, failed)
        }
        done.set(accountId, row)
      }
      setResults((current) => [...(current ?? []).filter((row) => !done.has(row.accountId)), ...done.values()])
      setStage('result')
    } finally {
      setRunning(null)
      setPlanned(null)
      lock.current = false
      setBusy(false)
    }
  }

  const missingNote = (row: AccountResult) => row.missing > 0 ? `${formatNumber(row.missing)}${unit}は${BULK_MISSING_REASON}。` : ''
  const stoppedNote = (row: AccountResult) => `${row.sent > 0 || row.missing > 0 || row.failed > 0 ? '残り' : ''}${formatNumber(row.stopped)}${unit}は止まったため配っていません`
  const outcome = (row: AccountResult): Pick<OutcomeRow, 'state' | 'detail'> => row.stopped > 0
    ? { state: 'failed', detail: `${row.sent > 0 ? `${formatNumber(row.sent)}${unit}を配りました。` : ''}${missingNote(row)}${row.failed > 0 ? `${formatNumber(row.failed)}${unit}を配れませんでした：${row.reason}。` : ''}${stoppedNote(row)}` }
    : row.failed > 0
    ? { state: 'failed', detail: `${row.sent > 0 ? `${formatNumber(row.sent)}${unit}を配りました。` : ''}${missingNote(row)}${formatNumber(row.failed)}${unit}を配れませんでした：${row.reason}` }
    : { state: 'succeeded', detail: `${row.sent > 0 ? `${formatNumber(row.sent)}${unit}を配りました` : row.missing > 0 ? '' : '配り済みでした'}${row.missing > 0 ? `${row.sent > 0 ? '。' : ''}${missingNote(row)}` : ''}` }

  const step: DistributionWindowStep = running ? 'run' : stage === 'pick' ? 'choose' : stage === 'confirm' ? 'confirm' : 'result'

  if (step === 'choose') {
    const shown = accountsInFolder(accounts, filter, membership).filter((account) => !search.trim() || account.name.includes(search.trim()))
    const folderRows = distributionFolderRows({ accounts, ...folders, selected, onChange: setSelected, disabled: busy })
    return <DistributionWindow dirty={false} title={title} step={step} onClose={close} lead={`配る${subject}：${formatNumber(total)}${unit}`}
      actions={<>
        <Button variant="secondary" onClick={close}>キャンセル</Button>
        <Button variant="primary" disabled={total === 0 || selected.length === 0} disabledReason={selected.length === 0 ? '配るアカウントを選んでください。' : undefined}
          onClick={() => { setResults(null); setNotice(null); confirmedIds.current = images.map((image) => image.id); setStage('confirm') }}><Check size={16} aria-hidden="true" />{`選んだ ${formatNumber(selected.length)} アカウントを確かめる`}</Button>
      </>}>
      {accountsFailed ? <Notice tone="danger" message="アカウントを読み込めませんでした。ページを再読み込みしてください。" /> : null}
      <ChooseStep
        folders={folderRows.length > 1 ? <DistributionFolderPanel rows={folderRows} activeId={filter} onSelect={onFilter} failed={Boolean(folders.failed)} /> : undefined}
        collapsedFolders={folderRows.length > 1 ? <FolderSelect aria-label="アカウントのフォルダ" label="フォルダ" value={filter} onChange={onFilter}
          folders={folders.folders.map(folderById)} allOption={{ value: 'all', label: 'すべて' }} unfiled={{ value: 'none', label: '未分類' }} /> : undefined}
        accounts={shown.map((account) => accountOf(account.id))} selected={selected} busy={busy} search={search} onSearch={setSearch}
        onToggle={(id, on) => setSelected((current) => on ? [...new Set([...current, id])] : current.filter((item) => item !== id))}
        onToggleAll={(on) => { const ids = shown.map((account) => account.id); setSelected((current) => on ? [...new Set([...current, ...ids])] : current.filter((id) => !ids.includes(id))) }}
        status={(id) => { const sent = total - pendingCount(id); return { label: `${formatNumber(total)}${unit}中 ${formatNumber(sent)}${unit}を配布済み`, tone: sent > 0 ? 'info' : 'neutral' } }}
        rowAction={(id) => <span>{pendingCount(id) > 0 ? `今回 ${formatNumber(pendingCount(id))}${unit}` : '配り済み'}</span>} />
    </DistributionWindow>
  }

  if (step === 'confirm') {
    return <DistributionWindow dirty={false} title={title} step={step} onClose={close} lead={`配った${subject}は${destination}へ`}
      actions={<>
        <Button variant="secondary" onClick={() => setStage('pick')}><ArrowLeft size={16} aria-hidden="true" />戻る</Button>
        <Button variant="primary" disabled={nothingToSend} disabledReason={nothingToSend ? '選んだアカウントには、もう配り終えています。' : undefined}
          busy={busy} busyLabel="配っています…" widthReserve="idle"
          onClick={() => run(chosen.map((account) => account.id), 'first')}><Send size={16} aria-hidden="true" />{`${formatNumber(chosen.length)} アカウントへ配る`}</Button>
      </>}>
      {notice ? <Notice tone="danger" message={notice} /> : null}
      <PlanStep lead={`${formatNumber(chosen.length)} アカウントへ、あわせて ${formatNumber(totalToSend)} ${unit}を配ります`}
        columns={[{ key: 'send', label: '今回配る', weight: 1.6 }, { key: 'done', label: '配り済み', weight: 2.2 }]}
        rows={chosen.map((account) => {
          const sent = total - pendingCount(account.id)
          return { account: accountOf(account.id), cells: { send: `${formatNumber(pendingCount(account.id))}${unit}`, done: sent > 0 ? `${formatNumber(sent)}${unit}（送らない）` : `0${unit}` } }
        })} />
    </DistributionWindow>
  }

  if (step === 'run' && running) {
    const rows: OutcomeRow[] = running.ids.map((id) => {
      const row = running.done.get(id)
      return { account: accountOf(id), ...(row ? outcome(row) : { state: id === running.current ? 'running' as const : 'waiting' as const }) }
    })
    return <DistributionWindow dirty={false} title={title} step="run" busy locked onClose={close} actions={<Button key="running" variant="primary" disabled busy busyLabel="配っています…" widthReserve="idle">配っています…</Button>}>
      <RunStep finished={running.done.size} total={running.ids.length} rows={rows} unknown={false} busy />
    </DistributionWindow>
  }

  return <DistributionWindow dirty={false} title={title} step="result" onClose={close}
    actions={<>
      <Button variant="secondary" onClick={close}>閉じる</Button>
      {failures.length > 0 ? <Button variant="primary" busy={busy} busyLabel="配っています…" widthReserve="idle" disabled={runner.blocked} disabledReason={runner.blocked ? runner.blockedReason ?? '今は配れません。ページを読み直してください。' : undefined} onClick={() => run(failures.map((row) => row.accountId), 'retry')}><RetryIcon />{`失敗した ${formatNumber(failures.length)} アカウントをやり直す`}</Button> : null}
    </>}>
    <ResultStep succeeded={succeeded.length} failed={failures.length} counts=""
      rows={(results ?? []).map((row) => ({ account: accountOf(row.accountId), ...outcome(row) }))}
      note={failures.length > 0 ? '成功したアカウントはそのまま残ります。やり直すのは失敗したアカウントだけです。' : `配った${subject}は${destination}に入ります。`} />
  </DistributionWindow>
}
