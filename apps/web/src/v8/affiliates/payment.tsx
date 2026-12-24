'use client'

import { favoriteFilterChoices } from '@/components/shared/favorite-filters-menu';


import { describeApiFailure } from '@/components/shared/api-error-message'
import { invalidateApiReads } from '@/lib/api/transport/read-cache'
import { isUncertainFailure } from './uncertain-failure'
import { readHeldPayoutExport } from './payout-export-memory'
import { daysUntilClose } from './payment-dates'
import { FolderDotName } from '@/components/shared/folder-dot'
import { useListUrlValue } from '@/components/shared/list-url-state'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Banknote, Calendar, CalendarCheck, FileText, Landmark, Lock, TriangleAlert, Wallet } from 'lucide-react'
import {
  api,
  type AffiliateAccountSettlementPreview,
  type AffiliateAccountSettlementResult,
  type AffiliatePaymentSummary,
  type AffiliatePayoutBatch,
  type AffiliateSettlementResume,
} from '@/lib/api'
import { formatNumber } from '@/lib/format'
import Button from '@/components/shared/button'
import KpiBand from '@/components/shared/kpi-band'
import KpiCard from '@/components/shared/kpi-card'
import ListState from '@/components/shared/list-state'
import Notice from '@/components/shared/notice'
import TruncatedText from '@/components/shared/truncated-text'
import { ActionCell, RowNameButton, DataTable, TableHeadRow, Td, Th, Tr } from '@/components/shared/table'
import { notifyToast } from '@/components/shared/toast'
import { PAYMENT_SECURITY_NOTICE, PaymentPagination } from './payment-footer'
import { currentSettlementPeriod, formatDate, formatMonthDay, formatYen, pageCountOf, pageOf, periodText } from './display'
import { AffiliatePaymentConfirmDialog } from './dialogs'
import { AFFILIATE_TABLE_LAYOUT, AffiliateFrame, useAffiliateShell } from './frame'
import { PayoutStepUpDialog, SettlementCloseDialog, existingPayoutBatch, payoutBatchText } from './payment-dialogs'
import { AffiliateToolbar, PerPageSelect, RetryButton, RowMenu, SavedSelect, StateCard, StatusPill, ToolbarNotices } from './parts'
import styles from './affiliates.module.css'
import { emptyValue } from '@/components/shared/empty-value'
import { SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'

/*
 * 成果とアフィリエイト「支払い」タブ。
 * - 締め期間は日本時間の暦月で固定する
 * - 締め済み台帳がある場合は settlementCurrent で続きから再開する
 * - アカウント切替時の遅い応答は世代番号で破棄する
 * - 明細発行・銀行用CSVは冪等キー付きで実行し、CSV書き出しは本人確認後に許可する
 * - 0円除外・持ち越し・取消差し引きの明細を案内帯に表示する
 */

type PayoutResumeBatch = Pick<AffiliatePayoutBatch, 'id' | 'state' | 'lineCount' | 'version' | 'totalAmount'>

type PaymentFilter = 'all' | 'bank_missing' | 'bank_ok'

const SAVED_VIEWS = [
  { value: '', label: 'よく使う絞り込み' },
  { value: 'all', label: '今回払う人' },
  { value: 'bank_missing', label: '振込先が足りない' },
  { value: 'bank_ok', label: '振込先の登録済み' },
]

export default function PaymentTab() {
  const saveErrors = useSaveFormErrors()
  const { readonly, narrow, accountId } = useAffiliateShell()
  const period = useMemo(() => currentSettlementPeriod(), [])
  /* 店の番号。店を替えて戻った時も、前の番号で待っていた返事を今の画面に入れない。 */
  const accountScope = useRef({ id: accountId, generation: 0 })
  if (accountScope.current.id !== accountId) {
    accountScope.current = { id: accountId, generation: accountScope.current.generation + 1 }
  }
  const [items, setItems] = useState<AffiliatePaymentSummary[]>([])
  const [preview, setPreview] = useState<AffiliateAccountSettlementPreview | null>(null)
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [query, setQuery] = useListUrlValue('q', '')
  const [filter, setFilter] = useListUrlValue<PaymentFilter>('filter', 'all')
  const [saved, setSaved] = useState('')
  const [pageSize, setPageSize] = useListUrlValue('pageSize', 20)
  const [page, setPage] = useListUrlValue('page', 1)
  const [confirmTarget, setConfirmTarget] = useState<{ id: string; name: string } | null>(null)
  const [closeOpen, setCloseOpen] = useState(false)
  const [closed, setClosed] = useState<AffiliateAccountSettlementResult | null>(null)
  const [resumed, setResumed] = useState<AffiliateSettlementResume | null>(null)
  const [batch, setBatch] = useState<PayoutResumeBatch | null>(null)
  const [preparedBatch, setPreparedBatch] = useState<PayoutResumeBatch | null>(null)
  const [operationError, setOperationError] = useState('')
  /* 振込データの準備が済んだか分からない時の知らせ。失敗とは言わない。 */
  const [payoutUnsure, setPayoutUnsure] = useState(false)
  const [operationBusy, setOperationBusy] = useState(false)
  const [payoutKey, setPayoutKey] = useState('')
  /* 同じ締めの振込データがもうあって、作る・書き出すを断られた時の知らせ。 */
  const [existingPayout, setExistingPayout] = useState<PayoutResumeBatch | null>(null)
  const statementKeys = useRef(new Map<string, string>())
  /* アカウント切替で遅れて戻った前アカウントの応答を捨てる。 */
  const loadSeq = useRef(0)

  const load = useCallback(async () => {
    const seq = ++loadSeq.current
    if (!accountId) {
      setLoadState('error')
      return
    }
    setLoadState('loading')
    setPreview(null)
    setClosed(null)
    setResumed(null)
    setBatch(null)
    setPreparedBatch(null)
    setExistingPayout(null)
    setPayoutKey('')
    setPayoutUnsure(false)
    setOperationError('')
    try {
      const [settlement, summaries, current] = await Promise.all([
        api.affiliates.settlementPreview(accountId, period),
        api.affiliates.paymentSummaries(accountId),
        readonly ? Promise.resolve({ success: true as const, data: null }) : api.affiliates.settlementCurrent(accountId, period),
      ])
      if (seq !== loadSeq.current) return
      if(!summaries.success || !Array.isArray(summaries.data) || !current.success)throw new Error('payment data unavailable')
      if (!settlement.success || !Array.isArray(settlement.data.affiliates)) throw new Error('payment data malformed')
      setItems(summaries.data)
      setPreview(settlement.data)
      const found = current?.success && current.data && typeof current.data === 'object' && 'settlementId' in current.data ? current.data : null
      setResumed(found)
      setPreparedBatch(found?.batch ?? null)
      if (found) {
        setClosed({
          kind: 'created',
          settlementId: found.settlementId,
          totalAmount: found.totalAmount,
          conversionCount: found.conversionCount,
          version: found.version,
          closedAt: found.closedAt ?? '',
        })
      }
      setLoadState('ready')
    } catch (saveFailure) {
      if (seq !== loadSeq.current) return
      const fieldFailure = saveErrors.capture(saveFailure)
      setItems([])
      setPreview(null)
      { if (!fieldFailure)
      setLoadState('error') }
    }
  }, [accountId, period, readonly, saveErrors])

  useEffect(() => { void load() }, [load])

  /* 前の店の操作の返事を待っていても、今の店の操作は止めない。 */
  useEffect(() => { setOperationBusy(false) }, [accountId])

  const summaries = useMemo(() => new Map(items.map((item) => [item.affiliateId, item])), [items])
  const rows = useMemo(() => preview?.affiliates ?? [], [preview])
  const missingBanks = rows.filter((item) => !item.bankProfileRegistered)
  const shown = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase('ja-JP')
    return rows.filter((item) => {
      if (needle && !`${item.affiliateName} ${item.code}`.toLocaleLowerCase('ja-JP').includes(needle)) return false
      if (filter === 'bank_missing') return !item.bankProfileRegistered
      if (filter === 'bank_ok') return item.bankProfileRegistered
      return true
    })
  }, [filter, query, rows])

  /* 締め済み台帳から再開したときは、明細の対象を台帳の内訳から取る。 */
  const statementTargets = useMemo<Array<{ affiliateId: string; affiliateName: string }>>(() => {
    if (resumed) {
      return resumed.affiliates.filter((item) => !item.statementIssued).map((item) => ({ affiliateId: item.affiliateId, affiliateName: item.affiliateName }))
    }
    return rows.map((item) => ({ affiliateId: item.affiliateId, affiliateName: item.affiliateName }))
  }, [rows, resumed])

  const issueStatements = async () => {
    if (!closed || !accountId || operationBusy || statementTargets.length === 0) return
    setOperationBusy(true)
    setOperationError('')
    try {
      const settled = await Promise.allSettled(statementTargets.map((item) => {
        const key = statementKeys.current.get(item.affiliateId) ?? crypto.randomUUID()
        statementKeys.current.set(item.affiliateId, key)
        return api.affiliates.createStatement({ lineAccountId: accountId, settlementId: closed.settlementId, affiliateId: item.affiliateId, expectedVersion: closed.version }, key)
      }))
      const failedNames: string[] = []
      let succeeded = 0
      settled.forEach((result, index) => {
        if (result.status === 'fulfilled' && result.value.success) succeeded += 1
        else failedNames.push(statementTargets[index].affiliateName)
      })
      if (failedNames.length === 0) {
        notifyToast(`${formatNumber(statementTargets.length)} 人分の支払明細を発行し、LINE通知を依頼しました。`)
      } else {
        if (succeeded > 0) notifyToast(`${formatNumber(succeeded)} 人分の支払明細を発行しました。`)
        const names = failedNames.slice(0, 5).join('、')
        const rest = failedNames.length > 5 ? `ほか${failedNames.length - 5} 人` : ''
        setOperationError(`${formatNumber(failedNames.length)} 人分を発行できませんでした（${names}${rest}）。もう一度押すと失敗分を試し直せます。`)
      }
      if (resumed && succeeded > 0) void load()
    } catch (cause) {
      const fieldFailure = saveErrors.capture(cause)

      { if (!fieldFailure)
      setOperationError(describeApiFailure(cause, '支払明細の発行')) }
    } finally {
      setOperationBusy(false)
    }
  }

  const csvExported = Boolean(preparedBatch && preparedBatch.state !== 'created')
  /* 書き出しは済んだのに、返事が途切れるなどでファイルを受け取っていない。 */
  const csvUnreceived = Boolean(csvExported && preparedBatch && readHeldPayoutExport(preparedBatch.id))
  const preparePayout = async () => {
    if (!closed || !accountId || operationBusy) return
    if (preparedBatch) {
      if (csvExported && !csvUnreceived) return
      setBatch(preparedBatch)
      return
    }
    const key = payoutKey || crypto.randomUUID()
    setPayoutKey(key)
    const generation = accountScope.current.generation
    const stillHere = () => accountScope.current.generation === generation
    setOperationBusy(true)
    setOperationError('')
    setPayoutUnsure(false)
    setExistingPayout(null)
    try {
      const response = await api.affiliates.createPayoutBatch({ lineAccountId: accountId, settlementId: closed.settlementId, expectedVersion: closed.version, bankFormat: 'zengin_csv' }, key)
      if (!response.success) throw new Error(response.error)
      if (!stillHere()) {
        notifyToast('切り替え前の店の振込データを作りました。その店に戻ると続けられます。', { tone: 'info' })
        return
      }
      setBatch(response.data)
      setPreparedBatch(response.data)
    } catch (cause) {
      if (!stillHere()) return
      const existing = existingPayoutBatch(cause, 'PAYOUT_BATCH_ALREADY_EXISTS')
      if (existing) {
        setPreparedBatch(existing)
        setExistingPayout(existing)
        return
      }
      if (isUncertainFailure(cause)) {
        /* 作れたかは読むだけで確かめる。できていれば、そのまま本人確認へ進む。 */
        invalidateApiReads('/api/affiliate-settlements')
        const current = await api.affiliates.settlementCurrent(accountId, period).catch(() => null)
        if (!stillHere()) return
        const found = current?.success ? current.data?.batch ?? null : null
        if (found) {
          setPreparedBatch(found)
          if (found.state === 'created') setBatch(found)
          else setExistingPayout(found)
        } else setPayoutUnsure(true)
        return
      }
      const fieldFailure = saveErrors.capture(cause)

      { if (!fieldFailure)
      setOperationError(describeApiFailure(cause, '振込先の確認')) }
    } finally {
      if (stillHere()) setOperationBusy(false)
    }
  }

  const download = (downloadUrl: string) => {
    const anchor = document.createElement('a')
    anchor.href = `${process.env.NEXT_PUBLIC_API_URL ?? ''}${downloadUrl}`
    anchor.download = ''
    anchor.click()
    notifyToast('銀行用CSVを書き出しました。ファイルは15分で期限切れになります。')
  }

  const ready = loadState === 'ready'
  const pageCount = pageCountOf(shown.length, pageSize)
  const currentPage = Math.min(page, pageCount)
  const paged = pageOf(shown, currentPage, pageSize)
  const closeInDays = daysUntilClose(preview?.periodTo)
  const issuedCount = resumed?.affiliates.filter((item) => item.statementIssued).length ?? 0
  const unsettledYen = items.reduce((sum, item) => sum + (item.unsettledReward ?? 0), 0)

  const loadingWord = '読み込んでいます'
  const errorWord = '読み込めませんでした'
  const stats = (
    <KpiBand>
      <KpiCard
        presentation="band"
        title="今回 払う額"
        icon={<Banknote size={16} aria-hidden="true" />}
        value={null}
        valueText={ready && preview ? formatYen(preview.totalAmount) : emptyValue('unknown')}
        unit=""
        detail={ready && preview ? `${formatNumber(rows.length)} 人・${formatNumber(preview.conversionCount)} 件` : loadState === 'loading' ? loadingWord : errorWord}
      />
      <KpiCard
        presentation="band"
        title="次の締め"
        icon={<Calendar size={16} aria-hidden="true" />}
        value={null}
        valueText={ready && preview ? formatMonthDay(preview.periodTo) : emptyValue('unknown')}
        unit=""
        detail={ready ? (closeInDays == null ? '締めると金額が固定されます' : closeInDays < 0 ? '締め日を過ぎています' : `あと ${formatNumber(closeInDays)}日`) : loadState === 'loading' ? loadingWord : errorWord}
      />
      <KpiCard
        presentation="band"
        title="次の支払日"
        icon={<CalendarCheck size={16} aria-hidden="true" />}
        value={null}
        valueText="—"
        unit=""
        detail="支払日はアフィリエイターごとの取り決めです"
        detailLayout="single"
      />
      <KpiCard
        presentation="band"
        title="今年 払った合計"
        icon={<Wallet size={16} aria-hidden="true" />}
        value={null}
        valueText="—"
        unit=""
        detail={ready && items.length > 0 ? `まだ払っていない ${formatYen(unsettledYen)}` : '振込の記録がつながると出ます'}
      />
    </KpiBand>
  )

  const closeBox = preview ? (
    <div className={styles.closeBox}>
        <div className={styles.closeCell}>
          <span className={styles.closeTitle}>今回の締め</span>
          <span className={closed ? styles.closeDone : styles.closeYet}>{closed ? '締めました' : 'まだ締めていません'}</span>
        </div>
        <div className={styles.closeCell}>
          <span className={styles.closeLabel}>期間</span>
          <span className={styles.closeValue}>{periodText(preview)}</span>
        </div>
        <div className={styles.closeCell}>
          <span className={styles.closeLabel}>対象</span>
          <span className={styles.closeValue}>{`${formatNumber(rows.length)} 人・${formatNumber(preview.conversionCount)} 件`}</span>
        </div>
        <div className={styles.closeCell}>
          <span className={styles.closeLabel}>合計</span>
          <span className={styles.closeValue}>{formatYen(preview.totalAmount)}</span>
        </div>
        <p className={styles.closeNote}>締めると金額が固定されます。締めたあとの取消は、次の支払いで差し引きます。</p>
        {readonly ? null : (
          <Button
            type="button"
            variant="primary"
            onClick={() => setCloseOpen(true)}
            disabled={!preview.conversionCount || Boolean(closed)}
            title={closed ? 'この期間は締めました' : !preview.conversionCount ? '締められる成果がありません' : undefined}
          >
            <Lock size={16} aria-hidden="true" /> 期間を締める…
          </Button>
        )}
    </div>
  ) : null

  const notices = (
    <>
      <ToolbarNotices error={operationError || undefined} warn={payoutUnsure ? '振込データを作れたか、確認できませんでした。もう一度押しても、二重には作りません。' : undefined}>
        {preview?.carriedOver && preview.carriedOver.count > 0 ? (
          <div className={styles.fullRow}><Notice tone="info">{`前の締めから持ち越した分 ${formatNumber(preview.carriedOver.count)} 件・${formatYen(preview.carriedOver.amount)} を含んでいます。締める期間は ${formatDate(preview.periodFrom)}〜${formatDate(preview.periodTo)} です。`}</Notice></div>
        ) : null}
        {(preview?.totalDeduction ?? 0) > 0 || (preview?.carriedDeduction?.amount ?? 0) > 0 ? (
          <div className={styles.fullRow}><Notice tone="info">{`締めたあとに取り消された分 ${formatYen(preview?.totalDeduction ?? 0)} を差し引いています。${(preview?.carriedDeduction?.amount ?? 0) > 0 ? `今回引ききれない ${formatYen(preview?.carriedDeduction?.amount ?? 0)} は次回へ繰り越し、正の振込はその分だけ減ります。` : ''}`}</Notice></div>
        ) : null}
        {preview?.excludedZeroAmount && preview.excludedZeroAmount.count > 0 ? (
          <div className={styles.fullRow}><Notice tone="warn">{`報酬が0円の成果 ${formatNumber(preview.excludedZeroAmount.count)} 件は、支払えないため今回の締め対象から外れています。対象は「期間を締める」の確かめで見られます。`}</Notice></div>
        ) : null}
        {existingPayout ? (
          <div className={styles.fullRow}>
            <Notice
              tone="warn"
              role="alert"
              message={existingPayout.state === 'created'
                ? `この締めの振込データはすでにあります（${payoutBatchText(existingPayout)}）。新しくは作っていません。`
                : `この締めの振込データはすでにあり、書き出し済みです（${payoutBatchText(existingPayout)}）。二重の振込を防ぐため、もう1つは書き出せません。`}
              action={existingPayout.state === 'created' && !readonly ? (
                <Button type="button" onClick={() => { setBatch(existingPayout); setExistingPayout(null) }}>すでにある振込データを開く</Button>
              ) : undefined}
            />
          </div>
        ) : null}
        {closed ? (
          <div className={styles.fullRow}>
            <Notice tone="success">
              {resumed
                ? `${formatDate(closed.closedAt)} に締めた記録を読み出しました。${issuedCount > 0 ? `明細は ${formatNumber(resumed.affiliates.length)} 人中 ${formatNumber(issuedCount)} 人分が発行済みです。` : ''}${csvExported ? '銀行用CSVは書き出し済みです。' : resumed.batch ? '振込用CSVの準備も作成済みです。' : '明細と銀行用CSVの準備を続けられます。'}`
                : `${formatDate(closed.closedAt)} に ${formatYen(closed.totalAmount)}・${formatNumber(closed.conversionCount)} 件を締めました。${csvExported ? '明細を準備できます。銀行用CSVは書き出し済みです。' : '明細と銀行用CSVを準備できます。'}`}
            </Notice>
          </div>
        ) : null}
      </ToolbarNotices>
      <div className={styles.fullRow}>
        <div className={styles.noticeStack}>
          {ready && missingBanks.length > 0 ? (
            <Notice tone="info" icon={<TriangleAlert size={16} aria-hidden="true" />}>
              {`振込先が登録されていない人が ${formatNumber(missingBanks.length)} 人います（${missingBanks.slice(0, 3).map((item) => item.affiliateName).join('・')}${missingBanks.length > 3 ? ` ほか${formatNumber(missingBanks.length - 3)} 人` : ''}）。締める前に、本人に登録をお願いしてください。`}
            </Notice>
          ) : null}
          {closeBox}
        </div>
      </div>
    </>
  )

  const chips = favoriteFilterChoices<PaymentFilter>({ id: 'status', label: "振込先で絞り込む", defaultValue: "all", value: filter, onChange: (value) => { setSaved(''); setFilter(value); setPage(1) }, onClear: () => { setSaved(''); setFilter('all'); setPage(1) }, options: [
      { value: 'all', label: '今回払う人', count: ready ? rows.length : undefined },
      { value: 'bank_missing', label: '振込先が足りない', count: ready ? missingBanks.length : undefined },
    ] })

  const trailing = (
    <>
      <SavedSelect groups={[chips]} value={saved} options={SAVED_VIEWS.filter(option => option.value === 'bank_ok')} onChange={(value) => { setSaved(value); if (value) { setFilter(value as PaymentFilter); setPage(1) } }} />
      <PerPageSelect value={pageSize} onChange={(value) => { setPageSize(value); setPage(1) }} />
    </>
  )

  const toolbar = (
    <AffiliateToolbar
      narrow={narrow}
      notices={notices}
      search={{ placeholder: '名前・振込先で探す', value: query, onChange: (value) => { setQuery(value); setPage(1) } }}
      chips={undefined}
      trailing={trailing}
    />
  )

  const table = (
    <div className={styles.tableWrap}>
      <DataTable columnLayout={AFFILIATE_TABLE_LAYOUT}>
        <thead>
          <TableHeadRow data-table-layout="columns">
            <Th grow>払う相手</Th>
            <Th align="right" className={styles.colPayAmount}>今回 払う額</Th>
            <Th collapseAt="narrow" align="right" className={styles.colPayCount}>中身</Th>
            <Th collapseAt="narrow" className={styles.colPayBank}>振込先</Th>
            <Th className={styles.colPayState}>状態</Th>
            <Th className={styles.colPayOps}>操作</Th>
          </TableHeadRow>
        </thead>
        <tbody>
          {paged.map((item) => {
            const summary = summaries.get(item.affiliateId)
            const gross = item.grossAmount ?? item.amount + (item.deduction ?? 0)
            return (
              <Tr key={item.affiliateId} data-table-layout="columns">
                <Td grow><FolderDotName>
                  <span className={styles.stack}>
                    <RowNameButton title={item.affiliateName} onClick={() => setConfirmTarget({ id: item.affiliateId, name: item.affiliateName })}>{item.affiliateName}</RowNameButton>

                  </span>
                </FolderDotName></Td>
                <Td align="right" className={styles.colPayAmount}>
                  <span className={styles.stackEnd}>
                    <span className={styles.cellNum}>{formatYen(item.amount)}</span>
                    <span className={styles.rowWrapEnd}><TruncatedText value={`元の報酬 ${formatYen(gross)} − 取消 ${formatYen(item.deduction ?? 0)}`} /></span>
                  </span>
                </Td>
                <Td collapseAt="narrow" align="right" className={styles.colPayCount}><span className={styles.cellNum}>{`${formatNumber(item.conversionCount)} 件`}</span></Td>
                <Td collapseAt="narrow" className={styles.colPayBank}>
                  {item.bankProfileRegistered ? (
                    <span className={styles.stack}>
                      <span className={styles.cellNum}>登録済み</span>
                      <span className={styles.rowPlan}>口座番号は本人だけに表示</span>
                    </span>
                  ) : (
                    /* 絵 ：赤い「未登録」の下に、だれの手待ちかを添える。 */
                    <span className={styles.stack}>
                      <span className={`${styles.cellNum} ${styles.cellDanger}`}>未登録</span>
                      <span className={styles.rowPlan}>本人の登録待ち</span>
                    </span>
                  )}
                </Td>
                <Td className={styles.colPayState}>
                  <span className={styles.stack}>
                    <StatusPill tone={item.bankProfileRegistered ? 'active' : 'warn'}>{item.bankProfileRegistered ? '確定できる' : '振込先待ち'}</StatusPill>
                    {item.bankProfileRegistered && summary?.holdDays ? <span className={styles.rowPlan}>{`認めてから ${formatNumber(summary.holdDays)}日保留`}</span> : null}
                  </span>
                </Td>
                <ActionCell className={styles.colPayOps}>
                  {/* 行の右端は「…」メニューに統一し、明細確認はその中から開く。 */}
                  <RowMenu
                    label={`${item.affiliateName}の支払いの操作`}
                    items={[{ id: 'detail', label: '明細を見る', onSelect: () => setConfirmTarget({ id: item.affiliateId, name: item.affiliateName }) }]}
                  />
                </ActionCell>
              </Tr>
            )
          })}
        </tbody>
      </DataTable>
    </div>
  )

  const body = loadState === 'loading' ? (
    <ListState kind="loading" title="支払いを読み込んでいます" />
  ) : loadState === 'error' ? (
    <StateCard tone="error" title="支払いの集計を読み込めませんでした" description="数の帯は「—」にしています。道具はそのまま使えます。" action={<RetryButton onRetry={() => { void load() }} />} />
  ) : rows.length === 0 ? (
    <StateCard icon={<Wallet size={16} aria-hidden="true" />} title="今回締められる報酬はありません" description="保留期間を過ぎた承認済みの成果があると出ます" />
  ) : shown.length === 0 ? (
    <StateCard title="条件に合うものはありません" description="検索や絞り込みを外すと、すべて出ます" action={<Button type="button" onClick={() => { setQuery(''); setFilter('all'); setSaved('') }}>条件を外す</Button>} />
  ) : (
    <>
      {table}
      <p className={styles.footNote}>{PAYMENT_SECURITY_NOTICE}</p>
    </>
  )

  const pager = ready ? (
    <PaymentPagination total={shown.length} page={currentPage} pageSize={pageSize} pageCount={pageCount} onPageChange={setPage} />
  ) : undefined

  const actions = readonly ? undefined : (
    <span className={styles.headActions}>
      <Button
        type="button"
        onClick={() => { void preparePayout() }}
        disabled={!closed || operationBusy || (csvExported && !csvUnreceived)}
        title={!closed ? '期間を締めると書き出せます' : undefined} busy={Boolean(operationBusy)} busyLabel="処理中…"
      >
        <Landmark size={16} aria-hidden="true" /> {csvUnreceived ? '銀行用 CSV を受け取る…' : csvExported ? '銀行用 CSV は出力済み' : preparedBatch ? '銀行用 CSV の出力を再開…' : '銀行用 CSV…'}
      </Button>
      <Button
        type="button"
        onClick={() => { void issueStatements() }}
        disabled={!closed || operationBusy || statementTargets.length === 0}
        title={!closed ? '期間を締めると出せます' : undefined} busy={Boolean(operationBusy)} busyLabel="処理中…"
      >
        <FileText size={16} aria-hidden="true" /> {resumed && issuedCount > 0 ? `支払明細をまとめて出す（残り${formatNumber(statementTargets.length)} 人）` : '支払明細をまとめて出す'}
      </Button>
    </span>
  )

  return (
    <SaveErrorScope errors={saveErrors}><AffiliateFrame
      help={PAYMENT_SECURITY_NOTICE}
      actions={actions}
      stats={stats}
      toolbar={toolbar}
      pagination={pager}
      overlays={accountId ? <>
        <SettlementCloseDialog
          preview={closeOpen ? preview : null}
          accountId={accountId}
          onClose={() => setCloseOpen(false)}
          onClosed={(result) => {
            setClosed(result)
            setPayoutKey(crypto.randomUUID())
            statementKeys.current.clear()
            notifyToast('締めの記録を追記しました。')
          }}
        />
        <PayoutStepUpDialog batch={batch} accountId={accountId} period={period} onFoundExported={setPreparedBatch} onClose={() => setBatch(null)} onAlreadyExported={(exported) => { setPreparedBatch(exported); setExistingPayout(exported) }} onExported={(url) => { setPreparedBatch((current) => current ? { ...current, state: 'exported' } : current); download(url) }} />
        <AffiliatePaymentConfirmDialog
          target={confirmTarget}
          accountId={accountId}
          settlement={preview?.affiliates.find((item) => item.affiliateId === confirmTarget?.id) ?? null}
          periodTo={preview?.periodTo ?? null}
          onClose={() => setConfirmTarget(null)}
          onConfirmed={() => { void load() }}
        />
      </> : null}
    >
      {body}
    </AffiliateFrame></SaveErrorScope>
  )
}
