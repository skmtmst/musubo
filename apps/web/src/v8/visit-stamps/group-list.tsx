'use client'
import Link from 'next/link'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Plus } from 'lucide-react'
import type { VisitStampGroupSummary } from '@line-crm/shared'
import { ListPage } from '@/components/templates'
import Button from '@/components/shared/button'
import ConfirmDialog from '@/components/shared/confirm-dialog'
import { GridCell, GridHeadRow, GridNameCell, GridRow, GridTable } from '@/components/shared/grid-table'
import ListState from '@/components/shared/list-state'
import { RowActions } from '@/components/shared/row-actions'
import { SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import StatusBadge from '@/components/shared/status-badge'
import { japaneseDetailOf } from '@/components/shared/api-error-message'
import { notifyToast } from '@/components/shared/toast'
import { usePageTitle } from '@/components/shell/page-chrome'
import { useAccount } from '@/contexts/account-context'
import { formatNumber } from '@/lib/format'
import { hqVisitStampsApi } from '@/lib/hq-visit-stamps-api'
import { jstDate } from '@/lib/jst-datetime'
import styles from './group.module.css'

const EDIT = '/hq/visit-stamps/edit'
const editHref = (id: string, tab?: 'stats') => `${EDIT}?${new URLSearchParams({ id, ...(tab ? { tab } : {}) })}`

/** 統括：グループ共通のカードの一覧。止める・再開するはここで済ませ、中身は編集の画面で変える。 */
export function GroupStampListV8() {
  usePageTitle('来店スタンプ')
  const router = useRouter(), { accounts } = useAccount()
  const [cards, setCards] = useState<VisitStampGroupSummary[] | null>(null), [error, setError] = useState<unknown>(null)
  const [target, setTarget] = useState<VisitStampGroupSummary | null>(null), [busy, setBusy] = useState(false), [failure, setFailure] = useState('')
  const latest = useRef(0), saveErrors = useSaveFormErrors()
  const load = useCallback(async () => {
    const turn = ++latest.current
    setError(null)
    try {
      const { data } = await hqVisitStampsApi.list(jstDate().slice(0, 7))
      if (turn === latest.current) setCards(data)
    } catch (reason) { if (turn === latest.current) setError(reason) }
  }, [])
  useEffect(() => { void load(); return () => { latest.current++ } }, [load])
  const storeNames = (card: VisitStampGroupSummary) => card.accountIds.map(id => accounts.find(account => account.id === id)?.name).filter(Boolean).join('・')
  const close = () => { if (!busy) { setTarget(null); setFailure('') } }
  const toggle = async () => {
    if (!target || busy) return
    setBusy(true); setFailure('')
    try {
      const { data } = await hqVisitStampsApi.read(target.id)
      await hqVisitStampsApi.save(target.id, { name: data.name, settings: data.settings, policy: data.policy, active: !target.active, expectedVersion: data.version,
        stores: data.stores.map(({ accountId, transferMode }) => ({ accountId, transferMode })) })
      notifyToast(target.active ? 'カードを止めました' : 'カードを再開しました')
      setTarget(null); void load()
    } catch (reason) { if (!saveErrors.capture(reason)) setFailure(japaneseDetailOf(reason) || '変えられませんでした。もう一度お試しください') } finally { setBusy(false) }
  }
  // 止めたカードがある時だけ、状態の列を出す。
  const stopped = Boolean(cards?.some(card => !card.active))
  const create = <Button variant="primary" href={EDIT}><Plus size={16} aria-hidden="true" />共通カードを作る</Button>
  return (
    <SaveErrorScope errors={saveErrors}><ListPage title="来店スタンプ" help="グループのどの店でも、ためて使えるスタンプカードです。たまり方は店ごとに決めます。店だけのカードは、各アカウントの来店スタンプで作ります。" actions={cards?.length ? create : undefined} tableInset>
      {cards === null ? error ? <ListState kind="error" error={error} onRetry={() => load()} /> : <ListState kind="loading" />
        : !cards.length ? <ListState kind="empty" title="共通のカードはまだありません" description="作ると、選んだ店のどこでも、ためて使えるようになります。" action={create} /> : (
          <GridTable label="共通カードの一覧" design={{ columns: stopped ? 'minmax(0, 1fr) 80px 96px 96px 128px 36px' : 'minmax(0, 1fr) 96px 96px 128px 36px', gap: '16px', rowPadding: '0 16px', rowHeight: '80px', fontSize: 'var(--text-label)' }}>
            <GridHeadRow><GridCell role="columnheader">カード</GridCell>{stopped ? <GridCell role="columnheader">状態</GridCell> : null}<GridCell role="columnheader">持っている人</GridCell><GridCell role="columnheader">今月 たまった</GridCell><GridCell role="columnheader">今月 使った特典</GridCell><GridCell role="columnheader"><span className="sr-only">操作</span></GridCell></GridHeadRow>
            {cards.map(card => (
              <GridRow key={card.id}>
                <GridNameCell folder={false} name={<Link href={editHref(card.id)}>{card.name}<span className={styles.stores}>{storeNames(card) || '使っている店はありません'}</span></Link>} />
                {stopped ? <GridCell><StatusBadge size="compact" tone={card.active ? 'success' : 'neutral'}>{card.active ? '使用中' : '停止中'}</StatusBadge></GridCell> : null}
                <GridCell>{formatNumber(card.people)}人</GridCell><GridCell>{formatNumber(card.given)}個</GridCell><GridCell>{formatNumber(card.used)}件</GridCell>
                <GridCell><RowActions subjectName={card.name} menuItems={[
                  { id: 'edit', label: 'カードを変更する', onSelect: () => router.push(editHref(card.id)) },
                  { id: 'stats', label: '店ごとの数を見る', onSelect: () => router.push(editHref(card.id, 'stats')) },
                  { id: 'toggle', label: card.active ? 'カードを止める' : 'カードを再開する', onSelect: () => setTarget(card) },
                ]} /></GridCell>
              </GridRow>
            ))}
          </GridTable>
        )}
      <ConfirmDialog open={target !== null} title={`「${target?.name ?? ''}」を${target?.active ? '止めますか？' : '再開しますか？'}`}
        description={target?.active
          ? `${target.accountIds.length ? `使用中の${formatNumber(target.accountIds.length)}店で、` : ''}押せなく・使えなくなります。お客さまの数は消えません。一覧の「…」から、いつでも再開できます。`
          : `${target && storeNames(target) ? `${storeNames(target)}で、` : ''}またためて使えるようになります。お客さまの数は、止める前のままです。`}
        confirmLabel={target?.active ? '止める' : '再開する'} busy={busy} error={failure || undefined} onCancel={close} onConfirm={toggle} />
    </ListPage></SaveErrorScope>
  )
}
