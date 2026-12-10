'use client'

/*
 * 選んだ画像をアカウントへ配る窓。プロジェクトの画面の上に開き、
 * 窓の中を「選ぶ → 確かめる → 配る → 結果」と切り替える。
 * 配り済みの画像は送らない。失敗したアカウントだけをやり直せる。
 */
import { useRef, useState } from 'react'
import { ArrowLeft, Check, RotateCw, Send } from 'lucide-react'
import Dialog from '@/components/shared/dialog'
import { Steps } from '@/components/templates/steps'
import Notice from '@/components/shared/notice'
import StatusBadge from '@/components/shared/status-badge'
import { formatNumber } from '@/lib/format'
import type { BannerImage } from '@/lib/hq-banners'
import { DistributionAccountPicker, type useDistributionFolders } from '@/v8/hq-templates/public/distribution-accounts/index'
import styles from './project.module.css'

type Target = { id: string; name: string }
type AccountResult = { accountId: string; sent: number; failed: number; reason: string }
type Stage = 'pick' | 'confirm' | 'result'

/** このアカウントへまだ配っていない画像。配り済みの画像は送らない。 */
export function imagesToDeliver(images: BannerImage[], accountId: string): BannerImage[] {
  return images.filter((image) => !image.deliveredAccountIds.includes(accountId))
}

export function deliverPlanText(total: number, pending: number): string {
  if (pending === 0) return `配るものはありません（${formatNumber(total)}枚とも配り済み）`
  return pending === total ? `${formatNumber(pending)}枚を配る` : `${formatNumber(pending)}枚を配る（${formatNumber(total - pending)}枚は配り済み）`
}

export function BannerDistributionV8({ projectName, images, accounts, accountsFailed, folders, filter, onFilter, deliverImage, failureMessage, onClose }: {
  projectName: string
  /** 配る画像（選んだ画像）。配るたびに親が最新の配布先へ置き換える。 */
  images: BannerImage[]
  accounts: Target[]
  accountsFailed: boolean
  folders: ReturnType<typeof useDistributionFolders>
  filter: string; onFilter: (id: string) => void
  /** 1枚を、渡したアカウントへ配る。失敗は投げる。 */
  deliverImage: (image: BannerImage, accountIds: string[]) => Promise<void>
  failureMessage: (caught: unknown) => string
  /** 閉じる。配り終えた画像の番号を渡す（親が選択から外す）。 */
  onClose: (deliveredImageIds: string[]) => void
}) {
  const [selected, setSelected] = useState<string[]>([])
  const [search, setSearch] = useState('')
  const [stage, setStage] = useState<Stage>('pick')
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [results, setResults] = useState<AccountResult[] | null>(null)
  /** 配り始めた時点の枚数。配っている間は、窓の行をこの数のまま出す。 */
  const [planned, setPlanned] = useState<Record<string, number> | null>(null)
  const lock = useRef(false)
  const delivered = useRef(new Set<string>())

  const total = images.length
  const title = `アカウントへ配る：${projectName}（${formatNumber(total)}枚）`
  const chosen = accounts.filter((account) => selected.includes(account.id))
  const pendingCount = (accountId: string) => imagesToDeliver(images, accountId).length
  const nothingToSend = chosen.every((account) => pendingCount(account.id) === 0)
  const failures = results?.filter((row) => row.failed > 0) ?? []
  const succeeded = results?.filter((row) => row.failed === 0) ?? []
  const totalToSend = chosen.reduce((sum, account) => sum + (planned?.[account.id] ?? pendingCount(account.id)), 0)

  const close = () => { if (!busy) onClose([...delivered.current]) }

  const run = async (accountIds: string[]) => {
    if (lock.current || accountIds.length === 0) return
    lock.current = true
    setPlanned(Object.fromEntries(accountIds.map((accountId) => [accountId, imagesToDeliver(images, accountId).length])))
    setBusy(true)
    const rows = new Map<string, AccountResult>(accountIds.map((accountId) => [accountId, { accountId, sent: 0, failed: 0, reason: '' }]))
    const batch = images.map((image) => ({ image, ids: accountIds.filter((accountId) => !image.deliveredAccountIds.includes(accountId)) })).filter((item) => item.ids.length > 0)
    try {
      for (const [index, item] of batch.entries()) {
        setProgress({ done: index, total: batch.length })
        try {
          await deliverImage(item.image, item.ids)
          for (const accountId of item.ids) rows.get(accountId)!.sent += 1
          delivered.current.add(item.image.id)
        } catch (caught) {
          const reason = failureMessage(caught)
          for (const accountId of item.ids) { const row = rows.get(accountId)!; row.failed += 1; row.reason = reason }
          delivered.current.delete(item.image.id)
        }
      }
      setResults((current) => [...(current ?? []).filter((row) => !rows.has(row.accountId)), ...rows.values()])
      setStage('result')
    } finally {
      setProgress(null)
      setPlanned(null)
      lock.current = false
      setBusy(false)
    }
  }

  const resultText = (row: AccountResult) => row.failed > 0
    ? `${row.sent > 0 ? `${formatNumber(row.sent)}枚を配りました。` : ''}${formatNumber(row.failed)}枚を配れませんでした：${row.reason}`
    : row.sent > 0 ? `${formatNumber(row.sent)}枚を配りました` : '配り済みでした'

  const step = stage === 'pick' ? 0 : stage === 'result' ? 3 : busy ? 2 : 1
  const stepKeys = ['pick', 'confirm', 'run', 'result'] as const
  const steps = <Steps readOnly label="配る手順" currentKey={stepKeys[step]} steps={(['選ぶ', '確かめる', '配る', '結果'] as const).map((label, index) => ({ key: stepKeys[index], label, state: index < step ? 'done' as const : index === step ? 'current' as const : 'todo' as const }))} />
  const actions = stage === 'pick'
    ? { cancelLabel: 'キャンセル', onCancel: close, confirmLabel: `選んだ ${formatNumber(selected.length)} アカウントを確かめる`, confirmIcon: <Check size={16} />,
      confirmDisabled: total === 0 || selected.length === 0, confirmDisabledReason: selected.length === 0 ? '配るアカウントを選んでください。' : undefined,
      onConfirm: () => { setResults(null); setStage('confirm') } }
    : stage === 'confirm'
      ? { cancelLabel: '戻る', onCancel: () => { if (!busy) setStage('pick') }, confirmLabel: `${formatNumber(chosen.length)} アカウントへ配る`, confirmIcon: <Send size={16} />, busyLabel: '配っています…',
        confirmDisabled: nothingToSend, confirmDisabledReason: nothingToSend ? '選んだアカウントには、もう配り終えています。' : undefined, onConfirm: () => run(chosen.map((account) => account.id)) }
      : { cancelLabel: '閉じる', onCancel: close,
        ...(failures.length > 0 ? { confirmLabel: `失敗した ${formatNumber(failures.length)} アカウントをやり直す`, confirmIcon: <RotateCw size={16} />, busyLabel: '配っています…', onConfirm: () => run(failures.map((row) => row.accountId)) } : {}) }

  return (
    <Dialog open size="wide" contentLayout="form" headerIcon={false} title={title} busy={busy} dirty={false} steps={steps} stepKey={stepKeys[step]}
      footerLead={stage === 'pick' ? `配る画像：${formatNumber(total)}枚` : undefined}
      {...(stage === 'pick' ? { designContentPadding: '0' } : {})} {...actions}>
      {stage === 'pick' ? <div className={styles.distributionPick} data-banner-distribution="pick">
        {accountsFailed ? <Notice tone="danger" message="アカウントを読み込めませんでした。ページを再読み込みしてください。" /> : null}
        <DistributionAccountPicker selectAll showCount={false} accounts={accounts} folders={folders} selected={selected} onChange={setSelected}
          filter={filter} onFilter={onFilter} search={search} onSearch={setSearch} busy={busy}
          accountState={(accountId) => {
            const pending = pendingCount(accountId)
            return <StatusBadge size="compact" tone={total - pending > 0 ? 'info' : 'neutral'}>{`${formatNumber(total)}枚中 ${formatNumber(total - pending)}枚を配布済み`}</StatusBadge>
          }}
          accountMeta={(accountId) => selected.includes(accountId) ? (pendingCount(accountId) > 0 ? `今回 ${formatNumber(pendingCount(accountId))}枚` : '配り済み') : null} />
      </div> : null}
      {stage === 'confirm' ? <div className={styles.distributionBody} data-banner-distribution={busy ? 'run' : 'confirm'}>
        <p className={styles.distributionLead} role="status">{busy && progress
          ? `${formatNumber(progress.total)} 枚中 ${formatNumber(progress.done + 1)} 枚目を配っています`
          : `${formatNumber(chosen.length)} アカウントへ、あわせて ${formatNumber(totalToSend)} 枚を配ります`}</p>
        {busy && progress ? <progress className={styles.distributionProgress} aria-label="配布の進み具合" value={progress.done} max={progress.total} /> : null}
        <div className={styles.distributionRows}>
          {chosen.map((account) => (
            <div key={account.id} className={styles.distributionRow}>
              <span className={styles.distributionRowName}>{account.name}</span>
              <span className={styles.distributionRowText}>{deliverPlanText(total, planned?.[account.id] ?? pendingCount(account.id))}</span>
            </div>
          ))}
        </div>
        <p className={styles.distributionNote}>{busy ? '配っている間は、この窓を閉じられません。' : '配った画像は、各アカウントの登録メディアのフォルダ「02_バナー」に入ります。配り済みの画像は送りません。'}</p>
      </div> : null}
      {stage === 'result' && results ? <div className={styles.distributionBody} data-banner-distribution="result">
        <p className={styles.distributionLead} role="status">{`成功 ${formatNumber(succeeded.length)} アカウント・失敗 ${formatNumber(failures.length)} アカウント`}</p>
        <div className={styles.distributionRows}>
          {results.map((row) => (
            <div key={row.accountId} className={styles.distributionRow}>
              <span className={styles.distributionRowName}>{accounts.find((account) => account.id === row.accountId)?.name ?? row.accountId}</span>
              <span className={styles.distributionRowText}>{resultText(row)}</span>
              <StatusBadge size="compact" tone={row.failed > 0 ? 'danger' : 'success'}>{row.failed > 0 ? '失敗' : '成功'}</StatusBadge>
            </div>
          ))}
        </div>
        {failures.length > 0 ? <p className={styles.distributionNote}>成功したアカウントはそのまま残ります。やり直すのは失敗したアカウントだけです。</p> : null}
      </div> : null}
    </Dialog>
  )
}
