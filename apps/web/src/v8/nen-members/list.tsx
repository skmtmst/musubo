'use client'

import FavoriteFiltersMenu, { favoriteFilterChoices } from '@/components/shared/favorite-filters-menu';

import { useListUrlValue } from '@/components/shared/list-url-state'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useListNavigationRouter as useRouter } from '@/components/shared/list-navigation'
import Button from '@/components/shared/button'
import ListState from '@/components/shared/list-state'
import { RowActions } from '@/components/shared/row-actions'
import Select from '@/components/shared/select'
import SearchField from '@/components/shared/search-field'

import Pagination from '@/components/shared/pagination'
import PageSizeSelect from '@/components/shared/page-size-select'
import ListRange from '@/components/ui/list-range'
import { ApiError } from '@/lib/api'
import { formatNumber } from '@/lib/format'
import {
  nenRanksApi,
  type NenMemberListData,
  type NenMemberRow,
  type NenMemberSort,
  type NenRankSettingsData,
} from '@/lib/nen-ranks-api'
import { RankChip, yen } from './parts'
import styles from './members.module.css'
import { emptyValue } from '@/components/shared/empty-value'
import { SaveErrorField } from '@/components/shared/save-form-errors'
import { GridTable, GridHeadRow, GridRow, GridNameCell } from '@/components/shared/grid-table'
import { ListPager } from '@/components/templates/list-page'
import { ListToolbarRow, ListToolbarEnd, ListToolbarSearchSlot } from '@/components/shared/list-toolbar'

/*
 * ★V8-B 会員一覧。今の V8 の会員一覧（app/nen/members/members-v8.tsx の MembersTabV8）を
 * 写した。検索・よく使う札・並び・件数・ページ送り・行の「…」は今と同じ口・同じ指定。
 */

type ListStatus = 'loading' | 'ready' | 'error' | 'forbidden'

export default function MembersListV8({
  accountId,
  settings,
}: {
  accountId: string
  settings: NenRankSettingsData | null
}) {
  const router = useRouter()
  const [status, setStatus] = useState<ListStatus>('loading')
  const [data, setData] = useState<NenMemberListData | null>(null)
  const [query, setQuery] = useListUrlValue('q', '')
  /** よく使う札：○○以上（上位2ランク）・ペットあり・EC未連携。 */
  const [chipTopRanks, setChipTopRanks] = useListUrlValue('chipTopRanks', false)
  const [chipPet, setChipPet] = useListUrlValue('chipPet', false)
  const [petSelection, setPetSelection] = useListUrlValue<'with' | 'without'>('petSelection', 'with')
  const [chipUnlinked, setChipUnlinked] = useListUrlValue('chipUnlinked', false)
  const [rank, setRank] = useListUrlValue('rank', '')
  const [sort, setSort] = useListUrlValue<NenMemberSort>('sort', 'annual_desc')
  const [page, setPage] = useListUrlValue('page', 1)
  const [pageSize, setPageSize] = useListUrlValue('pageSize', 20)
  const requestRef = useRef(0)

  /*
   * `?? []` をそのまま書くと、読み込み中に毎回新しい配列が生えて
   * 下の useMemo 連鎖がすべて揺れ、load が作り直されて取得がループする。
   */
  const rankSource = useMemo(() => data?.ranks ?? settings?.ranks ?? [], [data?.ranks, settings?.ranks])
  const sorted = useMemo(() => [...rankSource].sort((a, b) => b.annualThresholdYen - a.annualThresholdYen), [rankSource])
  const topTwoKeys = useMemo(() => sorted.slice(0, 2).map((item) => item.key), [sorted])
  /* load の依存には配列ではなく、内容で比べられる結合文字を使う（取得ループを防ぐ）。 */
  const topTwoKeyQuery = topTwoKeys.join(',')

  const load = useCallback(async () => {
    const request = ++requestRef.current
    setStatus('loading')
    try {
      const res = await nenRanksApi.members(accountId, {
        q: query,
        rank,
        ranks: chipTopRanks && topTwoKeyQuery ? topTwoKeyQuery.split(',') : undefined,
        link: chipUnlinked ? 'unlinked' : undefined,
        pet: chipPet ? petSelection : 'any',
        sort,
        page,
        pageSize,
      })
      if (request !== requestRef.current) return
      if (!res.success) throw new Error(res.error)
      setData(res.data)
      setStatus('ready')
    } catch (caught) {
      if (request !== requestRef.current) return
      setStatus(caught instanceof ApiError && caught.status === 403 ? 'forbidden' : 'error')
    }
  }, [accountId, query, rank, chipTopRanks, chipPet, petSelection, chipUnlinked, page, pageSize, sort, topTwoKeyQuery])

  useEffect(() => {
    void load()
  }, [load])

  const kpis = data?.kpis ?? settings?.kpis ?? null
  const unlinkedCount = kpis ? kpis.members - (kpis.linkedMembers ?? kpis.members) : undefined
  const topTwoCount = kpis ? topTwoKeys.reduce((sum, key) => sum + (kpis.byRank[key] ?? 0), 0) : undefined
  const topTwoLabel = sorted[1] ? `${sorted[1].name}以上` : '上位ランク'
  const filtering = Boolean(query.trim()) || chipTopRanks || chipPet || chipUnlinked || Boolean(rank)

  const clearFilters = () => {
    setQuery('')
    setChipTopRanks(false)
    setChipPet(false)
    setPetSelection('with')
    setChipUnlinked(false)
    setRank('')
    setPage(1)
  }

  return (
    <div className={styles.listBody}>


      <ListToolbarRow>
        <ListToolbarSearchSlot>
          <SearchField
            aria-label="会員を検索"
            placeholder="会員を探す"
            value={query}
            onChange={(value) => { setQuery(value); setPage(1) }}
            onClear={() => { setQuery(''); setPage(1) }}
          />
        </ListToolbarSearchSlot>
        <ListToolbarEnd>
          <FavoriteFiltersMenu groups={[
            { id: 'member', heading: '会員', items: [
              { id: 'top', label: topTwoLabel, count: topTwoCount, selected: chipTopRanks,
                title: `今年の購入が ${yen(sorted[1]?.annualThresholdYen ?? 0)} 以上の会員`,
                onSelect: () => { const next = !chipTopRanks; setChipTopRanks(next); if (next) setRank(''); setPage(1) } },
              { id: 'unlinked', label: 'EC未連携', count: unlinkedCount, selected: chipUnlinked,
                onSelect: () => { setChipUnlinked(!chipUnlinked); setPage(1) } },
            ] },
            favoriteFilterChoices({ id: 'pet', label: 'ペット', defaultValue: 'all', value: chipPet ? petSelection : 'all',
              onChange: value => { setChipPet(value !== 'all'); if (value !== 'all') setPetSelection(value === 'without' ? 'without' : 'with'); setPage(1) },
              onClear: () => { setChipPet(false); setPage(1) },
              options: [{ value: 'all', label: 'すべて' }, { value: 'with', label: '登録あり', count: kpis?.petMembers }, { value: 'without', label: '未登録' }],
            }),
            favoriteFilterChoices({ id: 'rank', label: 'ランク', defaultValue: '', value: rank,
              onChange: value => { setRank(value); if (value) setChipTopRanks(false); setPage(1) },
              options: [{ value: '', label: 'すべて' }, ...rankSource.map(item => ({ value: item.key, label: item.name }))],
            }),
          ]} />
          <SaveErrorField names={["sort"]}><Select
            aria-label="並び順"
            value={sort}
            onChange={(value) => { setSort(value as NenMemberSort); setPage(1) }}
            options={[
              { value: 'annual_desc', label: '年間の購入額が多い順' },
              { value: 'lifetime_desc', label: 'ライフタイムが多い順' },
              { value: 'balance_desc', label: 'マイル残高が多い順' },
              { value: 'recent', label: '最終購入が新しい順' },
            ]}
          /></SaveErrorField>
          <PageSizeSelect value={pageSize} options={[10, 20, 50]} onChange={(value) => { setPageSize(value); setPage(1) }} />
        </ListToolbarEnd>
      </ListToolbarRow>

      <section>
        {status === 'loading' && !data ? (
          <ListState kind="loading" title="会員を読み込んでいます" />
        ) : status === 'forbidden' ? (
          <ListState kind="forbidden" />
        ) : status === 'error' ? (
          <ListState kind="error" title="会員を読み込めませんでした" description="通信の状態を確認して、もう一度お試しください。" onRetry={() => void load()} />
        ) : data && data.items.length === 0 ? (
          filtering ? (
            <ListState
              kind="empty"
              title="条件に合う会員はいません"
              description="検索や絞り込みを外すと、すべて出ます。"
              action={<Button variant="secondary" onClick={clearFilters}>条件を外す</Button>}
            />
          ) : (
            <ListState kind="empty" emptyPreset="readonly" title="まだ会員がいません" description="ネットショップの会員が LINE と結びつくと、ここに並びます。" />
          )
        ) : data ? (
          <>
            {/* 絵 AOWoJ：表は白い板の幅いっぱい（行の内側 24）。列は 会員・ランク・通年・ライフタイム・マイル残高・ペット・最終購入・マイル還元・「…」。 */}
            <GridTable className={styles.mTable}label="会員の一覧" framed={false} design={{ columns: 'var(--tpl-rest3-mb-cols)', gap: 'var(--tpl-rest3-mb-gap)', rowPadding: 'var(--tpl-rest3-mb-row-pad)', fontSize: 'var(--polish-text-body)' }}>
              <div role="rowgroup">
                <GridHeadRow className={`${styles.mRow} ${styles.mHead}`}>
                  <span role="columnheader">会員</span>
                  <span role="columnheader">ランク</span>
                  <span role="columnheader">年間の購入額</span>
                  <span role="columnheader">ライフタイム</span>
                  <span role="columnheader">マイル残高</span>
                  <span role="columnheader">ペット</span>
                  <span role="columnheader" className={styles.mWide}>最終購入</span>
                  <span role="columnheader" className={styles.mWide}>マイル還元</span>
                  <span role="columnheader"><span className={styles.srOnly}>操作</span></span>
                </GridHeadRow>
              </div>
              <div role="rowgroup">
                {data.items.map((member) => (
                  <MemberRow key={member.friendId} member={member} onOpen={(href) => router.push(href)} />
                ))}
              </div>
            </GridTable>
            <ListPager>
              <ListRange
                total={data.total}
                first={data.total === 0 ? 0 : (data.page - 1) * data.pageSize + 1}
                last={Math.min(data.total, data.page * data.pageSize)}
              />
              <Pagination page={data.page} pageCount={Math.max(1, Math.ceil(data.total / data.pageSize))} onPageChange={setPage} />
            </ListPager>
            <p className={styles.listHint}>行の「…」から 会員の詳細・友だちを開く・ECで開く。</p>
          </>
        ) : null}
      </section>
    </div>
  )
}

function MemberRow({
  member,
  onOpen,
}: {
  member: NenMemberRow
  onOpen: (href: string) => void
}) {
  const friendDetail = `/friends/detail?id=${encodeURIComponent(member.friendId)}`
  return (
    <GridRow className={styles.mRow} data-row-id={member.friendId}>
      <GridNameCell folder={false} name={
        <span className={styles.memberName} title={`${member.name || '（名前なし）'} ／ ${member.customerId ? `EC会員 ${member.customerId}` : 'EC未連携'}`}>{member.name || '（名前なし）'}</span>}/>
      <span role="cell"><RankChip name={member.rankName} /></span>
      <span role="cell"><span className={styles.numStrong}>{yen(member.annualMilesYen)}</span></span>
      <span role="cell"><span className={styles.numSoft}>{yen(member.lifetimeMilesYen)}</span></span>
      <span role="cell"><span className={styles.numPlain}>{formatNumber(member.mileBalance)}</span></span>
      <span role="cell" className={styles.cellText} title={member.petNames ?? ''}>
        {member.petNames ? `${member.petNames}${member.petCount > 2 ? ` ほか${member.petCount - 2}頭` : ''}` : emptyValue('unknown')}
      </span>
      <span role="cell" className={`${styles.cellText} ${styles.mWide}`}>{member.lastPurchasedAt ? member.lastPurchasedAt.slice(5, 10).replace('-', '/') : emptyValue('unknown')}</span>
      <span role="cell" className={styles.mWide}><span className={styles.numStrong}>{member.mileRatePercent == null ? emptyValue('unknown') : `${member.mileRatePercent}%`}</span></span>
      <span role="cell" className={styles.mOps}>
        {/*
          行の「…」：会員の詳細（＝友だち詳細の会員の区画）・友だちを開く・ECで開く。
          EC 側に会員の管理ページの住所は無いので、「ECで開く」はECのつなぎの画面へ。
        */}
        <RowActions
          subjectName={member.name || 'この会員'}
          menuItems={[
            { id: 'detail', label: '会員の詳細', external: false, href: friendDetail, onSelect: () => onOpen(friendDetail) },
            { id: 'friend', label: '友だちを開く', external: false, href: `${friendDetail}&tab=info`, onSelect: () => onOpen(`${friendDetail}&tab=info`) },
            {
              id: 'ec',
              label: 'ECで開く',
              href: '/ec-commerce',
              external: false,
              disabled: !member.customerId,
              disabledReason: 'ECと結びついていません',
              onSelect: () => onOpen('/ec-commerce'),
            },
          ]}
        />
      </span>
    </GridRow>
  )
}
