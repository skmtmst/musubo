'use client'

/*
 * ★V8 分析「返事の速さ」（C12）。
 * 集計開始後に記録された LINE の手動の最初の返信を、担当者ごとの中央値・当時の期限内割合・週別の推移で表示する。
 * 自動応答は担当者の返信と分けて数え、Instagram・店舗メールは対象外であることを明記する。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import Button from '@/components/shared/button'
import { ValueBarChart } from '@/components/shared/charts'
import ListState from '@/components/shared/list-state'
import { ListToolbarFrame, ListToolbarRow } from '@/components/shared/list-toolbar'
import Notice from '@/components/shared/notice'
import { pastPeriod } from '@/components/shared/period-picker'
import { forbiddenMessageForRole } from '@/components/shared/role-forbidden-message'
import { DataTable, TableHeadRow, Td, Th, Tr } from '@/components/shared/table'
import TextLink from '@/components/shared/text-link'
import { csvFileName } from '@/lib/csv-file-name'
import { formatNumber } from '@/lib/format'
import { inboxResponseApi, type InboxResponseConversations, type InboxResponseResult } from '@/lib/api/helpers/gap3'
import { useStaffRole } from '@/lib/staff-role'
import { RangePickerV8 } from './common'
import { downloadCsv, formatAnalyticsDate, formatAnalyticsDateTime, useRegisterExport } from './parts'
import styles from './analytics.module.css'

const formatMinutes = (value: number | null) => (value === null ? '—' : `${Math.round(value * 10) / 10} 分`)
const formatRate = (value: number | null) => (value === null ? '—' : `${Math.round(value * 10) / 10}%`)

export default function InboxResponse({ accountId }: { accountId: string }) {
  const staffRole = useStaffRole()
  const [days, setDays] = useState(30)
  const [data, setData] = useState<InboxResponseResult | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [loading, setLoading] = useState(true)
  const [loadedKey, setLoadedKey] = useState('')
  const requestVersion = useRef(0)
  const detailVersion = useRef(0)
  const [detail, setDetail] = useState<{
    staffId: string | null
    name: string
    data: InboxResponseConversations | null
    error: boolean
    offset: number
  } | null>(null)

  const currentKey = `${accountId}:${days}`
  const isCurrentLoaded = !loading && loadedKey === currentKey

  const load = useCallback(async () => {
    const version = ++requestVersion.current
    detailVersion.current += 1
    setDetail(null)
    setLoading(true)
    setData(null)
    setError(null)
    try {
      const dates = pastPeriod(days)
      const res = await inboxResponseApi.get(accountId, dates.from, dates.to)
      if (version === requestVersion.current) setData(res.data)
    } catch (reason) {
      if (version === requestVersion.current) setError(reason)
    } finally {
      if (version === requestVersion.current) {
        setLoadedKey(`${accountId}:${days}`)
        setLoading(false)
      }
    }
  }, [accountId, days])

  useEffect(() => {
    const tracker = requestVersion
    void load()
    return () => { tracker.current += 1 }
  }, [load])

  const showDetails = async (staffId: string | null, name: string, offset = 0) => {
    if (!data) return
    const version = ++detailVersion.current
    setDetail({ staffId, name, data: null, error: false, offset })
    try {
      const response = await inboxResponseApi.conversations(accountId, data.period.from, data.period.to, staffId, offset)
      if (version === detailVersion.current) setDetail({ staffId, name, data: response.data, error: false, offset })
    } catch {
      if (version === detailVersion.current) setDetail({ staffId, name, data: null, error: true, offset })
    }
  }

  const hasRows = Boolean(data && (data.byStaff.length > 0 || (data.automatic.count ?? 0) > 0))
  const exportCsv = () => {
    if (!data) return
    downloadCsv(csvFileName('返事の速さ'), [
      ['担当者', '最初の返事までの中央値（分）', '期限内の割合（%）', '返信件数', '会話数'],
      ...data.byStaff.map((row) => [
        row.name,
        row.medianFirstResponseMinutes === null ? null : Math.round(row.medianFirstResponseMinutes * 10) / 10,
        row.withinSlaRate === null ? null : Math.round(row.withinSlaRate * 10) / 10,
        row.count,
        row.conversationCount,
      ]),
      ...(data.automatic.count !== null ? [['自動応答（送信数）', null, null, data.automatic.count, null]] : []),
    ])
  }
  const exportDisabled = !isCurrentLoaded || Boolean(error) || !hasRows
  const exportReason = !isCurrentLoaded
    ? '集計結果を読み込んでいます。'
    : error
      ? '集計を表示できませんでした。'
      : '書き出せる返信記録はありません。'
  useRegisterExport(exportCsv, exportDisabled, exportReason, Boolean(error))

  return (
    <div className={styles.body} data-gap="tab">
      <ListToolbarFrame>
        <ListToolbarRow>
          <RangePickerV8 size="small" days={days} onChange={setDays} />
        </ListToolbarRow>
      </ListToolbarFrame>
      <Notice tone="info">
        集計開始後の LINE の最初の返信を表示します（Instagram・店舗メールは対象外です）。自動応答は担当者の返信と分けて数えます。
      </Notice>
      {!isCurrentLoaded ? (
        <ListState kind="loading" title="返事の速さを読み込んでいます" />
      ) : error ? (
        <ListState
          kind="error"
          error={error}
          forbiddenDescription={forbiddenMessageForRole(staffRole, 'store', { error })}
          onRetry={() => void load()}
        />
      ) : !data || !hasRows ? (
        <ListState
          kind="empty"
          title="この期間の返信記録はありません"
          description="期間中に記録された LINE の返信があると、担当者ごとの速さと週ごとの推移が表示されます。"
          emptyPreset="readonly"
        />
      ) : (
        <div className={styles.reportStack}>
          <DataTable label="担当者ごとの返事の速さ" columnSizing="content">
            <thead>
              <TableHeadRow>
                <Th grow>担当者</Th>
                <Th align="right">最初の返事までの中央値</Th>
                <Th align="right">期限内の割合</Th>
                <Th align="right">件数</Th>
              </TableHeadRow>
            </thead>
            <tbody>
              {data.byStaff.map((row) => (
                <Tr key={row.staffId ?? 'unknown'}>
                  <Td grow>{row.name}</Td>
                  <Td align="right">{formatMinutes(row.medianFirstResponseMinutes)}</Td>
                  <Td align="right">{formatRate(row.withinSlaRate)}</Td>
                  <Td align="right">
                    <Button variant="secondary" onClick={() => void showDetails(row.staffId, row.name)}>
                      {`${formatNumber(row.count)} 件（${formatNumber(row.conversationCount)} 会話）`}
                    </Button>
                  </Td>
                </Tr>
              ))}
              {data.automatic.count !== null ? (
                <Tr>
                  <Td grow>自動応答（送信数）</Td>
                  <Td align="right">—</Td>
                  <Td align="right">—</Td>
                  <Td align="right">{`${formatNumber(data.automatic.count)} 件`}</Td>
                </Tr>
              ) : null}
            </tbody>
          </DataTable>

          <section className={styles.reportCard} aria-labelledby="inbox-response-weekly-heading">
            <div className={styles.reportHead}>
              <h2 id="inbox-response-weekly-heading" className={styles.hoursTitle}>週ごとの最初の返事までの時間（中央値）</h2>
            </div>
            {data.weekly.length > 0 ? (
              <ValueBarChart
                label="週ごとの最初の返事までの時間"
                unit="分"
                items={data.weekly.map((row) => ({
                  key: row.week,
                  label: row.week,
                  value: row.medianFirstResponseMinutes === null ? null : Math.round(row.medianFirstResponseMinutes * 10) / 10,
                  note: `（${formatNumber(row.count)} 件）`,
                }))}
              />
            ) : (
              <div className={styles.emptyChart}>この期間の週別データはありません</div>
            )}
          </section>

          {detail ? (
            <section className={styles.reportCard} aria-label={`${detail.name}の会話`}>
              <div className={styles.reportHead}>
                <h2 className={styles.hoursTitle}>{`${detail.name}の会話`}</h2>
                <span className={styles.spacer} />
                <Button
                  variant="secondary"
                  onClick={() => {
                    detailVersion.current += 1
                    setDetail(null)
                  }}
                >
                  閉じる
                </Button>
              </div>
              {detail.error ? (
                <ListState
                  kind="error"
                  title="会話を読み込めませんでした"
                  onRetry={() => void showDetails(detail.staffId, detail.name, detail.offset)}
                />
              ) : !detail.data ? (
                <ListState kind="loading" />
              ) : !detail.data.items.length ? (
                <ListState kind="empty" title="この期間の会話はありません" emptyPreset="readonly" />
              ) : (
                <>
                  <DataTable label={`${detail.name}の会話`} columnSizing="content">
                    <thead>
                      <TableHeadRow>
                        <Th grow>お客さま</Th>
                        <Th>最新の返信日時</Th>
                      </TableHeadRow>
                    </thead>
                    <tbody>
                      {detail.data.items.map((item) => (
                        <Tr key={`${item.chatId}:${item.respondedAt}`}>
                          <Td grow>
                            <TextLink href={`/chats?friend=${encodeURIComponent(item.friendId)}`}>{item.name}</TextLink>
                          </Td>
                          <Td>{formatAnalyticsDateTime(item.respondedAt)}</Td>
                        </Tr>
                      ))}
                    </tbody>
                  </DataTable>
                  {detail.offset > 0 || detail.data.nextOffset !== null ? (
                    <div className={styles.pager}>
                      {detail.offset > 0 ? (
                        <Button variant="secondary" onClick={() => void showDetails(detail.staffId, detail.name, Math.max(0, detail.offset - 100))}>
                          前の100件
                        </Button>
                      ) : null}
                      {detail.data.nextOffset !== null ? (
                        <Button variant="secondary" onClick={() => void showDetails(detail.staffId, detail.name, detail.data!.nextOffset!)}>
                          次の100件
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                </>
              )}
            </section>
          ) : null}

          <p className={styles.caption}>
            {`集計期間 ${formatAnalyticsDate(data.period.from)}〜${formatAnalyticsDate(data.period.to)}`}
          </p>
        </div>
      )}
    </div>
  )
}
