'use client'

/*
 * 案件の決まり（報酬・数える期間・上限・受付期間）を、現行版・上限の残り・版の履歴と
 * 合わせて表示・編集する。保存するたびに新しい版が追加され、過去版は不変として残る。
 */
import { useCallback, useEffect, useId, useState } from 'react'
import { api, type AffiliateOffer, type OfferCapStatus, type OfferVersion } from '@/lib/api'
import Dialog from '@/components/shared/dialog'
import HelpTip from '@/components/shared/help-tip'
import { Field } from '@/components/shared/form-controls'
import { TextField } from '@/components/shared/text-field'
import ListState from '@/components/shared/list-state'
import NoteBar from '@/components/shared/note-bar'
import Progress from '@/components/shared/progress'
import { formatNumber } from '@/lib/format'
import { formatYen as polishFormatYen } from '@/lib/format'

function formatReception(from: string | null, to: string | null): string {
  const date = (iso: string) => iso.slice(0, 10).replaceAll('-', '/')
  if (from && to) return `${date(from)}〜${date(to)}`
  if (from) return `${date(from)}〜`
  if (to) return `〜${date(to)}`
  return '期間なし'
}

function formatSavedAt(iso: string): string {
  return iso.slice(0, 16).replace('T', ' ').replaceAll('-', '/')
}

function versionSummary(version: OfferVersion): string {
  const parts = [
    `1件 ${polishFormatYen(version.rewardAmount)}`,
    version.rewardMiles > 0 ? `＋${formatNumber(version.rewardMiles)}マイル` : null,
    `期間${version.windowDays}日`,
    version.capTotal != null ? `全体${formatNumber(version.capTotal)} 件` : null,
    version.capMonthlyPerAffiliate != null ? `月${version.capMonthlyPerAffiliate} 件` : null,
  ].filter((part): part is string => part !== null)
  return parts.join('・')
}

export interface OfferTermsFieldValues {
  windowDays: string
  capTotal: string
  capMonthly: string
  receptionFrom: string
  receptionTo: string
}

export const EMPTY_TERMS: OfferTermsFieldValues = {
  windowDays: '',
  capTotal: '',
  capMonthly: '',
  receptionFrom: '',
  receptionTo: '',
}

/** ISO（日時）→ 日付入力の形（YYYY-MM-DD）。空は空のまま。 */
export function toDateInput(iso: string | null | undefined): string {
  if (!iso) return ''
  const d = iso.slice(0, 10)
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : ''
}

/** 日付入力の形 → ISO。from はその日の始め、to はその日の終わり。 */
export function fromDateInput(date: string, end: boolean): string | null {
  if (!date) return null
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null
  return end ? `${date}T23:59:59.000+09:00` : `${date}T00:00:00.000+09:00`
}

export interface ParsedOfferTerms {
  windowDays?: number
  capTotal?: number | null
  capMonthlyPerAffiliate?: number | null
  receptionFrom?: string | null
  receptionTo?: string | null
}

/**
 * 決まりの入力を確かめる。壊れた値は人の言葉の誤りで返す。
 * 空の上限・受付は「なし」(null)、空の期間は「変えない」(undefined)。
 */
export function parseOfferTermsInput(values: OfferTermsFieldValues): {
  terms: ParsedOfferTerms
  error: string | null
  field?: keyof OfferTermsFieldValues
} {
  const terms: ParsedOfferTerms = {}
  if (values.windowDays.trim() !== '') {
    const windowDays = Number(values.windowDays)
    if (!Number.isInteger(windowDays) || windowDays < 1 || windowDays > 365) {
      return { terms, error: '数える期間は1〜365日で入力してください', field: 'windowDays' }
    }
    terms.windowDays = windowDays
  }
  for (const [key, label] of [
    ['capTotal', '全体の上限'],
    ['capMonthly', '1人あたり月の上限'],
  ] as const) {
    const raw = values[key].trim()
    if (raw === '') {
      terms[key === 'capTotal' ? 'capTotal' : 'capMonthlyPerAffiliate'] = null
    } else {
      const cap = Number(raw)
      if (!Number.isInteger(cap) || cap <= 0) {
        return { terms, error: `${label}は1以上の整数で入力してください。空にすると上限なしです`, field: key }
      }
      terms[key === 'capTotal' ? 'capTotal' : 'capMonthlyPerAffiliate'] = cap
    }
  }
  const from = values.receptionFrom ? fromDateInput(values.receptionFrom, false) : null
  const to = values.receptionTo ? fromDateInput(values.receptionTo, true) : null
  if (values.receptionFrom && !from) {
    return { terms, error: '受付の始めの日付が正しくありません', field: 'receptionFrom' }
  }
  if (values.receptionTo && !to) {
    return { terms, error: '受付の終わりの日付が正しくありません', field: 'receptionTo' }
  }
  if (from && to && from > to) {
    return { terms, error: '受付の終わりは始めより後にしてください', field: 'receptionTo' }
  }
  terms.receptionFrom = from
  terms.receptionTo = to
  return { terms, error: null }
}

/** 案件の作成・編集に入れる決まりの欄。補足は「？」に入れ、箱を高くしない。 */
export function OfferTermsFields({ values, onChange, disabled = false, errors = {} }: {
  values: OfferTermsFieldValues
  onChange: (next: OfferTermsFieldValues) => void
  disabled?: boolean
  errors?: Partial<Record<keyof OfferTermsFieldValues, string>>
}) {
  const fieldId = useId()
  const fields = [
    { key: 'windowDays', label: '数える期間（日）', type: 'number', min: 1, max: 365, placeholder: '例：30（空は今のまま）', help: 'リンクを開いてから数える期間です。既定は30日です。' },
    { key: 'capTotal', label: '全体の上限（件）', type: 'number', min: 1, placeholder: '例：200（空は上限なし）', help: 'この案件で付ける成果の数の上限です。上限に達したら受付を自動で止めます。' },
    { key: 'capMonthly', label: '1人あたり月の上限（件）', type: 'number', min: 1, placeholder: '例：10（空は上限なし）', help: '1人の紹介者に1か月で付ける数の上限です。上限に達したらその人の受付を止めます。' },
    { key: 'receptionFrom', label: '受付の始め', type: 'date' },
    { key: 'receptionTo', label: '受付の終わり', type: 'date' },
  ] as const
  return <>{fields.map((field) => <Field key={field.key} label={field.label} htmlFor={`${fieldId}-${field.key}`} error={errors[field.key]} help={'help' in field ? field.help : undefined}>
    <TextField id={`${fieldId}-${field.key}`} type={field.type} value={values[field.key]} disabled={disabled}
      min={'min' in field ? field.min : undefined} max={'max' in field ? field.max : undefined} step={field.type === 'number' ? 1 : undefined}
      placeholder={'placeholder' in field ? field.placeholder : undefined}
      onChange={(event) => onChange({ ...values, [field.key]: event.target.value })} />
  </Field>)}</>
}

export default function OfferTermsDialog({
  offer,
  onClose,
}: {
  offer: AffiliateOffer
  onClose: () => void
}) {
  const [status, setStatus] = useState<OfferCapStatus | null>(null)
  const [versions, setVersions] = useState<OfferVersion[]>([])
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setFailed(false)
    try {
      const [statusRes, versionsRes] = await Promise.all([
        api.affiliateOffers.capStatus(offer.id),
        api.affiliateOffers.versions(offer.id),
      ])
      if (statusRes.success && versionsRes.success && Array.isArray(versionsRes.data)) {
        setStatus(statusRes.data)
        setVersions(versionsRes.data)
      } else {
        setFailed(true)
      }
    } catch {
      setFailed(true)
    } finally {
      setLoading(false)
    }
  }, [offer.id])

  useEffect(() => {
    void load()
  }, [load])

  const version = status?.version ?? null
  const rewardAmount = version?.rewardAmount ?? offer.rewardAmount ?? 0
  const rewardMiles = version?.rewardMiles ?? offer.rewardMiles

  return (
    <Dialog open title={`決まり：${offer.name}`} onCancel={onClose}>
      {loading ? (
        <ListState kind="loading" title="決まりを読み込んでいます" />
      ) : failed || !status ? (
        <ListState
          kind="error"
          title="決まりを読み込めませんでした"
          description="通信を確かめて、もう一度お試しください。"
          onRetry={() => { void load() }}
        />
      ) : (
        <div className="space-y-4">
          {status.capped ? (
            <NoteBar tone="warn">上限に達したため、受付を止めています。新しい紹介には成果を付けません。</NoteBar>
          ) : null}
          <dl className="space-y-2 text-sm">
            <div className="flex gap-2">
              <dt className="text-ink-faint w-24 shrink-0">報酬</dt>
              <dd className="text-ink font-semibold tabular-nums">
                1 件 {polishFormatYen(rewardAmount)}
                {rewardMiles > 0 ? `＋${formatNumber(rewardMiles)}マイル` : null}
              </dd>
            </div>
            <div className="flex gap-2">
              <dt className="text-ink-faint flex w-24 shrink-0 items-center gap-1">
                数える期間
                <HelpTip label="数える期間の説明">
                  リンクを開いてから数える期間です。既定は30日です。
                </HelpTip>
              </dt>
              <dd className="text-ink tabular-nums">リンクを開いてから {version?.windowDays ?? 30}日</dd>
            </div>
            <div className="flex gap-2">
              <dt className="text-ink-faint flex w-24 shrink-0 items-center gap-1">
                上限
                <HelpTip label="上限の説明">
                  案件全体と、1人あたり月の件数です。上限に達したら受付を自動で止めます。
                </HelpTip>
              </dt>
              <dd className="text-ink">
                {status.capTotal != null || status.capMonthlyPerAffiliate != null ? (
                  <>
                    {status.capTotal != null ? `この案件で${formatNumber(status.capTotal)} 件` : null}
                    {status.capTotal != null && status.capMonthlyPerAffiliate != null ? '／' : null}
                    {status.capMonthlyPerAffiliate != null ? `1人月${status.capMonthlyPerAffiliate} 件` : null}
                  </>
                ) : (
                  '上限なし'
                )}
              </dd>
            </div>
            <div className="flex gap-2">
              <dt className="text-ink-faint w-24 shrink-0">受付</dt>
              <dd className="text-ink">{formatReception(version?.receptionFrom ?? null, version?.receptionTo ?? null)}</dd>
            </div>
          </dl>
          {status.capTotal != null ? (
            <Progress
              state="active"
              title={status.totalRemaining != null && status.totalRemaining > 0
                ? `上限まであと${formatNumber(status.totalRemaining)} 件`
                : '上限に達しました'}
              percent={Math.min(100, Math.round((status.totalUsed / status.capTotal) * 100))}
              countText={`${formatNumber(status.totalUsed)} / ${formatNumber(status.capTotal)} 件`}
            />
          ) : status.capMonthlyPerAffiliate != null ? (
            <p className="text-ink-secondary text-sm tabular-nums">
              1人あたり月{status.capMonthlyPerAffiliate} 件まで
            </p>
          ) : null}
          <section aria-label="決まりの履歴">
            <h3 className="text-ink text-xs font-semibold">決まりの履歴</h3>
            {versions.length === 0 ? (
              <p className="text-ink-faint mt-1 text-xs">まだ履歴がありません</p>
            ) : (
              <ul className="mt-1 space-y-1 text-xs">
                {versions.map((row) => (
                  <li key={row.id} className="text-ink-secondary">
                    <span className="text-ink font-medium tabular-nums">版{row.versionNumber}</span> {versionSummary(row)}
                    <span className="text-ink-faint">（{formatSavedAt(row.createdAt)}）</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </Dialog>
  )
}
