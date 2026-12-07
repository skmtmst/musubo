'use client'

/*
 * 選んだ画像をアカウントへ配る画面。並びはテンプレートの「アカウントへ配る」と同じ
 * （題・数の帯・左にアカウントのフォルダ・表・下に確かめるボタン）。
 * 確かめの窓で配る先と枚数を見てから配り、結果も同じ窓に出す。
 */
import { useMemo, useRef, useState } from 'react'
import { RotateCw, Send } from 'lucide-react'
import Button from '@/components/shared/button'
import Checkbox from '@/components/shared/checkbox'
import Dialog from '@/components/shared/dialog'
import { EmptyCell } from '@/components/shared/empty-value'
import { DistributionAccountName, DistributionToolbar } from '@/components/shared/distribution-table'
import FolderSelect from '@/components/shared/folder-select'
import KpiBand from '@/components/shared/kpi-band'
import KpiCard from '@/components/shared/kpi-card'
import Notice from '@/components/shared/notice'
import SearchField from '@/components/shared/search-field'
import StatusBadge from '@/components/shared/status-badge'
import { DataTable, TableHeadRow, Td, Th, Tr } from '@/components/shared/table'
import { DistributionPage } from '@/components/templates/distribution-page'
import { formatNumber } from '@/lib/format'
import type { BannerImage } from '@/lib/hq-banners'
import { accountsInFolder, DistributionFolderPanel, distributionFolderRows, type useDistributionFolders } from '@/v8/hq-templates/public/distribution-accounts/index'
import styles from './project.module.css'

type Target = { id: string; name: string }
type AccountResult = { accountId: string; sent: number; failed: number; reason: string }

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
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState('')
  const [results, setResults] = useState<AccountResult[] | null>(null)
  /** 配り始めた時点の枚数。配っている間は、窓の行をこの数のまま出す。 */
  const [planned, setPlanned] = useState<Record<string, number> | null>(null)
  const lock = useRef(false)
  const delivered = useRef(new Set<string>())

  const total = images.length
  const title = `アカウントへ配る：${projectName}（${formatNumber(total)}枚）`
  const keyword = search.trim().toLocaleLowerCase()
  const shown = useMemo(() => accountsInFolder(accounts, filter, folders.membership).filter((account) => !keyword || account.name.toLocaleLowerCase().includes(keyword)),
    [accounts, filter, folders.membership, keyword])
  const folderRows = distributionFolderRows({ accounts, folders: folders.folders, membership: folders.membership, selected, onChange: setSelected, disabled: busy })
  const chosen = accounts.filter((account) => selected.includes(account.id))
  const pendingCount = (accountId: string) => imagesToDeliver(images, accountId).length
  const nothingToSend = chosen.every((account) => pendingCount(account.id) === 0)
  const failures = results?.filter((row) => row.failed > 0) ?? []
  const succeeded = results?.filter((row) => row.failed === 0) ?? []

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
        setProgress(`${formatNumber(batch.length)} 枚中 ${formatNumber(index + 1)} 枚目を配っています`)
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
    } finally {
      setProgress('')
      setPlanned(null)
      lock.current = false
      setBusy(false)
    }
  }

  const allShownOn = shown.length > 0 && shown.every((account) => selected.includes(account.id))
  const resultText = (row: AccountResult) => row.failed > 0
    ? `${row.sent > 0 ? `${formatNumber(row.sent)}枚を配りました。` : ''}${formatNumber(row.failed)}枚を配れませんでした：${row.reason}`
    : row.sent > 0 ? `${formatNumber(row.sent)}枚を配りました` : '配り済みでした'

  return (
    <DistributionPage boardId="meBRB" title={title}
      stats={<KpiBand>
        <KpiCard title="配布先" value={accounts.length} unit="アカウント" detail="配ることのできるアカウント" />
        <KpiCard title="選んだアカウント" value={selected.length} unit="アカウント" detail="この内容を配る先" />
        <KpiCard title="配る画像" value={total} unit="枚" detail="選んだ画像" />
        <KpiCard title="配布完了" value={results ? succeeded.length : null} unit="アカウント" detail={results ? '今回の配布結果' : '配布前'} />
      </KpiBand>}
      notices={accountsFailed ? <Notice tone="danger" message="アカウントを読み込めませんでした。ページを再読み込みしてください。" /> : null}
      toolbar={<DistributionToolbar>
        <strong className={styles.distributionSelected}>{`選んだ ${formatNumber(selected.length)} アカウント`}</strong>
        <span className={styles.distributionSearch}><SearchField aria-label="アカウントを検索" placeholder="アカウント名で探す" value={search} onChange={setSearch} onClear={() => setSearch('')} /></span>
      </DistributionToolbar>}
      folders={folderRows.length > 1 ? <DistributionFolderPanel rows={folderRows} activeId={filter} onSelect={onFilter} failed={folders.failed} /> : undefined}
      collapsedFolders={folderRows.length > 1 ? <FolderSelect aria-label="アカウントのフォルダ" label="フォルダ" value={filter} onChange={onFilter}
        folders={folders.folders.map((folder) => ({ value: folder.id, label: folder.name, color: folder.color }))} allOption={{ value: 'all', label: 'すべて' }} unfiled={{ value: 'none', label: '未分類' }} /> : undefined}
      actions={<>
        <Button disabled={busy} onClick={close}>キャンセル</Button>
        <Button variant="primary" disabled={busy || total === 0 || selected.length === 0} onClick={() => { setResults(null); setConfirmOpen(true) }}>{`選んだ ${formatNumber(selected.length)} アカウントを確かめる`}</Button>
      </>}
      overlays={<Dialog open={confirmOpen} designWidth={720} title={title} busy={busy}
        description={results
          ? `${formatNumber(results.length)} アカウントへ配りました。成功 ${formatNumber(succeeded.length)}・失敗 ${formatNumber(failures.length)}。`
          : progress || '次のアカウントに、バナーを配ります。配り済みの画像は、もう一度は送りません。'}
        cancelLabel={results ? '閉じる' : '戻る'}
        onCancel={() => { if (busy) return; if (results) close(); else setConfirmOpen(false) }}
        {...(results
          ? failures.length > 0 ? { confirmLabel: `失敗した ${formatNumber(failures.length)} アカウントをやり直す`, confirmIcon: <RotateCw size={16} />, onConfirm: () => run(failures.map((row) => row.accountId)) } : {}
          : { confirmLabel: `${formatNumber(chosen.length)} アカウントへ配る`, confirmIcon: <Send size={16} />, confirmDisabled: nothingToSend, onConfirm: () => run(chosen.map((account) => account.id)) })}>
        <div className={styles.distributionRows}>
          {results ? results.map((row) => (
            <div key={row.accountId} className={styles.distributionRow}>
              <span className={styles.distributionRowName}>{accounts.find((account) => account.id === row.accountId)?.name ?? row.accountId}</span>
              <span className={styles.distributionRowText}>{resultText(row)}</span>
              <StatusBadge size="compact" tone={row.failed > 0 ? 'danger' : 'success'}>{row.failed > 0 ? '失敗' : '成功'}</StatusBadge>
            </div>
          )) : chosen.map((account) => (
            <div key={account.id} className={styles.distributionRow}>
              <span className={styles.distributionRowName}>{account.name}</span>
              <span className={styles.distributionRowText}>{deliverPlanText(total, planned?.[account.id] ?? pendingCount(account.id))}</span>
            </div>
          ))}
        </div>
      </Dialog>}
    >
      <DataTable aria-label="配るアカウント" columnWeights={[0.4, 4, 2.4, 1.6]}>
        <thead><TableHeadRow>
          <Th><Checkbox aria-label="表示中のアカウントをすべて選ぶ" checked={allShownOn} indeterminate={!allShownOn && shown.some((account) => selected.includes(account.id))} disabled={busy || shown.length === 0}
            onCheckedChange={(checked) => setSelected((current) => checked ? [...new Set([...current, ...shown.map((account) => account.id)])] : current.filter((id) => !shown.some((account) => account.id === id)))} /></Th>
          <Th>アカウント</Th><Th>配布状況</Th><Th>今回配る</Th>
        </TableHeadRow></thead>
        <tbody>
          {shown.map((account) => {
            const on = selected.includes(account.id)
            const pending = pendingCount(account.id)
            return <Tr key={account.id} selected={on} data-row-id={account.id}>
              <Td columnKind="check"><Checkbox id={`hq-banner-dist-${account.id}`} aria-label={account.name} checked={on} disabled={busy}
                onCheckedChange={(checked) => setSelected((current) => checked ? [...new Set([...current, account.id])] : current.filter((id) => id !== account.id))} /></Td>
              <Td grow><DistributionAccountName name={account.name} note={on ? '配る' : '配らない'} htmlFor={`hq-banner-dist-${account.id}`} folder={folders.membership?.get(account.id)?.folder} /></Td>
              <Td><StatusBadge size="compact" tone={total - pending > 0 ? 'info' : 'neutral'}>{`${formatNumber(total)}枚中 ${formatNumber(total - pending)}枚を配布済み`}</StatusBadge></Td>
              <Td>{on ? (pending > 0 ? `${formatNumber(pending)}枚` : '配り済み') : <EmptyCell />}</Td>
            </Tr>
          })}
        </tbody>
      </DataTable>
      {shown.length === 0 && !accountsFailed ? <p className={styles.distributionNone}>選択できるアカウントがありません。</p> : null}
    </DistributionPage>
  )
}
