'use client'
import { describeApiFailure } from '@/components/shared/api-error-message'

import { useCallback, useContext, useEffect, useId, useRef, useState } from 'react'
import { OverlayDepthContext } from '@/components/shared/overlay-utils'
import { useUnsavedGuard } from '@/lib/use-unsaved-guard'
import { UnsavedLeaveDialog } from '@/lib/unsaved-leave-dialog'
import type { LineAccount, Scenario, Tag } from '@line-crm/shared'
import { api, type AffiliateOffer } from '@/lib/api'
import { DialogFormRow } from '@/components/shared/dialog-form-row'
import Dialog, { DialogColumns } from '@/components/shared/dialog'
import RadioCard, { RadioCardGroup } from '@/components/shared/radio-card'
import { EntityKindField } from '@/components/shared/entity-picker-sources'
import { Field } from '@/components/shared/form-controls'
import { TextField, TextArea } from '@/components/shared/text-field'
import {
  EMPTY_TERMS,
  OfferTermsFields,
  parseOfferTermsInput,
  toDateInput,
  type OfferTermsFieldValues,
  type ParsedOfferTerms,
} from './offer-terms'
import NumberInput from '@/components/shared/number-field'
import { SaveErrorField, SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import EntitySelect, { entityOptionMetadata } from '@/components/shared/entity-select'

/*
 * 案件を作成・編集するモーダル（OfferFormModal）。
 * 受付期間・上限・数える期間の入力欄は offer-terms.tsx の共通部品を使う。
 */

// ── Offer form modal ─────────────────────────────────────────────────────────

interface OfferFormProps {
  initial?: AffiliateOffer | null
  accounts: LineAccount[]
  accountsStatus?: 'loading' | 'ready' | 'error'
  onRetryAccounts?: () => void
  tags: Tag[]
  scenarios: (Scenario & { stepCount?: number })[]
  onClose: () => void
  onSaved: () => void
}

export default function OfferFormModal({ initial, accounts, accountsStatus, onRetryAccounts, tags, scenarios, onClose, onSaved }: OfferFormProps) {
  const saveErrors = useSaveFormErrors()
  const isEdit = Boolean(initial)
  // スクリーンリーダー向けに、見えている項目名と入力欄を htmlFor・id で結び付ける。
  const fieldId = useId()
  const nameId = `${fieldId}-name`
  const descriptionId = `${fieldId}-description`
  const rewardAmountId = `${fieldId}-reward-amount`
  const rewardMilesId = `${fieldId}-reward-miles`
  const publishName = `${fieldId}-publish`
  const [name, setName] = useState(initial?.name ?? '')
  const [description, setDescription] = useState(initial?.description ?? '')
  const [rewardAmount, setRewardAmount] = useState(
    initial?.rewardAmount != null ? String(initial.rewardAmount) : '',
  )
  const [rewardMiles, setRewardMiles] = useState(
    initial?.rewardMiles != null ? String(initial.rewardMiles) : '',
  )
  const [lineAccountId, setLineAccountId] = useState(initial?.lineAccountId ?? '')
  const [tagId, setTagId] = useState(initial?.tagId ?? '')
  const [scenarioId, setScenarioId] = useState(initial?.scenarioId ?? '')
  const [isActive, setIsActive] = useState(initial?.isActive ?? false)
  const [submitting, setSubmitting] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<'name' | 'rewardAmount' | 'rewardMiles' | 'lineAccountId' | keyof OfferTermsFieldValues, string>>>({})
  const formRef = useRef<HTMLDivElement>(null)
  const showFieldError = useCallback((key: keyof typeof fieldErrors, message: string) => {
    setFieldErrors({ [key]: message })
    requestAnimationFrame(() => {
      const el = formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')
      el?.focus()
      el?.scrollIntoView?.({ block: 'center' })
    })
  }, [])

  // 案件の決まり（受付期間・上限・数える期間）。編集時は現行版で初期化し、
  // 読み込みが終わるまでは差分に含めない（未取得のまま保存して上限を消さないため）。
  const [terms, setTerms] = useState<OfferTermsFieldValues>(EMPTY_TERMS)
  const initialFields = useRef(JSON.stringify({ name, description, rewardAmount, rewardMiles, lineAccountId, tagId, scenarioId, isActive }))
  const initialTerms = useRef(JSON.stringify(EMPTY_TERMS))
  const dirty = initialFields.current !== JSON.stringify({ name, description, rewardAmount, rewardMiles, lineAccountId, tagId, scenarioId, isActive }) || initialTerms.current !== JSON.stringify(terms)
  const depth = useContext(OverlayDepthContext)
  const guard = useUnsavedGuard({ dirty: dirty || submitting, busy: submitting, onDiscard: onClose })
  const current = useRef({ submitting, target: guard.leaveTarget })
  current.current = { submitting, target: guard.leaveTarget }
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const discardAndLeave = () => {
    const target = guard.leaveTarget
    if (!alive.current || current.current.submitting || !target || current.current.target !== target) return
    current.current.target = null
    guard.disarm(); guard.confirmLeave()
  }
  const [termsBase, setTermsBase] = useState<ParsedOfferTerms | null>(null)
  const [termsLoaded, setTermsLoaded] = useState(!initial)
  /* 決まりの読み込みに失敗した場合は明示的に通知し、再読込できるようにする。 */
  const [termsFailed, setTermsFailed] = useState(false)
  const [termsAttempt, setTermsAttempt] = useState(0)

  useEffect(() => {
    if (!initial) return
    let cancelled = false
    setTermsFailed(false)
    void api.affiliateOffers.capStatus(initial.id)
      .then((res) => {
        if (cancelled) return
        if (!res.success || !res.data) {
          setTermsLoaded(false)
          setTermsFailed(true)
          return
        }
        const version = res.data.version
        const base: ParsedOfferTerms = {
          windowDays: version?.windowDays ?? 30,
          capTotal: version?.capTotal ?? null,
          capMonthlyPerAffiliate: version?.capMonthlyPerAffiliate ?? null,
          receptionFrom: version?.receptionFrom ?? null,
          receptionTo: version?.receptionTo ?? null,
        }
        if (cancelled) return
        setTermsBase(base)
        const loadedTerms = {
          windowDays: String(base.windowDays ?? 30),
          capTotal: base.capTotal != null ? String(base.capTotal) : '',
          capMonthly: base.capMonthlyPerAffiliate != null ? String(base.capMonthlyPerAffiliate) : '',
          receptionFrom: toDateInput(base.receptionFrom),
          receptionTo: toDateInput(base.receptionTo),
        }
        initialTerms.current = JSON.stringify(loadedTerms)
        setTerms(loadedTerms)
        setTermsLoaded(true)
      })
      .catch(() => {
        // 決まりが読めなくても、名前・報酬の編集はできる。決まりの差分は送らない。
        if (!cancelled) {
          setTermsLoaded(false)
          setTermsFailed(true)
        }
      })
    return () => {
      cancelled = true
    }
  }, [initial, termsAttempt])

  // 選べるタグ・シナリオは、選択中のLINEアカウントに属する有効なものだけに絞る
  // （別アカウントのものを送ると保存時にサーバー側で拒否されるため）。
  // アカウント未選択のときは候補を出さず先にアカウントを選ばせる。
  // 既存案件に無効な参照が残っている場合は、勝手に消さず選択中の値だけ別枠で示して修正できるようにする。
  const accountTags = tags.filter(
    (t) => lineAccountId !== '' && t.lineAccountId === lineAccountId && (t.status ?? 'active') === 'active',
  )
  const accountScenarios = scenarios.filter(
    (s) => lineAccountId !== '' && s.lineAccountId === lineAccountId && s.isActive !== false,
  )
  const tagIdStale = tagId !== '' && !accountTags.some((t) => t.id === tagId)
  const scenarioIdStale = scenarioId !== '' && !accountScenarios.some((s) => s.id === scenarioId)
  const staleTagName = tags.find((t) => t.id === tagId)?.name
  const staleScenarioName = scenarios.find((s) => s.id === scenarioId)?.name

  const handleSubmit = useCallback(async () => {
    if (submitting) return
    setFormError(null)
    setFieldErrors({})
    if (!name.trim()) {
      showFieldError('name', '案件名は必須です')
      return
    }
    const reward =
      rewardAmount.trim() === ''
        ? undefined
        : Number(rewardAmount)
    if (reward !== undefined && (!Number.isInteger(reward) || reward < 0)) {
      showFieldError('rewardAmount', '報酬額は0以上の整数で入力してください')
      return
    }
    const miles = rewardMiles.trim() === '' ? undefined : Number(rewardMiles)
    if (miles !== undefined && (!Number.isInteger(miles) || miles < 0)) {
      showFieldError('rewardMiles', '付与マイルは0以上の整数で入力してください')
      return
    }
    // 決まりの誤りは、その欄だけに出す。
    const parsed = parseOfferTermsInput(terms)
    if (parsed.error) {
      showFieldError(parsed.field ?? 'windowDays', parsed.error)
      return
    }
    // 案件は必ず1つの LINE アカウントに属する（作成も編集も Worker が空を断る）。画面の上から順に確かめ、押す前にこの欄で止める。
    if (!lineAccountId) {
      showFieldError('lineAccountId', '誘導する LINE アカウントを選んでください')
      return
    }
    // 編集では変えた決まりだけ送る。変えていない保存で版を増やさない。
    // 読み込めなかったときは決まりを送らない（上限の消失を防ぐ）。
    const termsDiff: ParsedOfferTerms = {}
    if (isEdit && termsLoaded && termsBase) {
      if (parsed.terms.windowDays !== undefined && parsed.terms.windowDays !== termsBase.windowDays) {
        termsDiff.windowDays = parsed.terms.windowDays
      }
      if (parsed.terms.capTotal !== termsBase.capTotal) {
        termsDiff.capTotal = parsed.terms.capTotal
      }
      if (parsed.terms.capMonthlyPerAffiliate !== termsBase.capMonthlyPerAffiliate) {
        termsDiff.capMonthlyPerAffiliate = parsed.terms.capMonthlyPerAffiliate
      }
      if (parsed.terms.receptionFrom !== termsBase.receptionFrom) {
        termsDiff.receptionFrom = parsed.terms.receptionFrom
      }
      if (parsed.terms.receptionTo !== termsBase.receptionTo) {
        termsDiff.receptionTo = parsed.terms.receptionTo
      }
    }

    setSubmitting(true)
    try {
      if (isEdit && initial) {
        const res = await api.affiliateOffers.update(initial.id, {
          name: name.trim(),
          description: description.trim() || null,
          rewardAmount: reward,
          rewardMiles: miles,
          ...termsDiff,
          lineAccountId: lineAccountId || null,
          tagId: tagId || null,
          scenarioId: scenarioId || null,
          isActive,
        })
        if (!res.success) {
          // 失敗応答は非2xxで fetchApi が例外にするので、ここに来るのは
          // 2xx なのに success:false の形だけ。それでも文言があれば見せる。
          setFormError((res as { error?: string }).error ?? '更新に失敗しました。通信を確かめて、もう一度お試しください。')
          setSubmitting(false)
          return
        }
      } else {
        const res = await api.affiliateOffers.create({
          name: name.trim(),
          description: description.trim() || null,
          rewardAmount: reward,
          rewardMiles: miles,
          windowDays: parsed.terms.windowDays,
          capTotal: parsed.terms.capTotal,
          capMonthlyPerAffiliate: parsed.terms.capMonthlyPerAffiliate,
          receptionFrom: parsed.terms.receptionFrom,
          receptionTo: parsed.terms.receptionTo,
          lineAccountId: lineAccountId || null,
          tagId: tagId || null,
          scenarioId: scenarioId || null,
          isActive,
        })
        if (!res.success) {
          setFormError((res as { error?: string }).error ?? '作成に失敗しました。通信を確かめて、もう一度お試しください。')
          setSubmitting(false)
          return
        }
      }
      onSaved()
      onClose()
    } catch (e) {
      const fieldFailure = saveErrors.capture(e)

      { if (!fieldFailure)
      setFormError(describeApiFailure(e, '保存')) }
    } finally {
      setSubmitting(false)
    }
  }, [submitting, name, description, rewardAmount, rewardMiles, terms, termsLoaded, termsBase, lineAccountId, tagId, scenarioId, isActive, isEdit, initial, onSaved, onClose, showFieldError, saveErrors])

  return (
    <SaveErrorScope errors={saveErrors}><Dialog
      contentLayout="form"
      designWidth={960}
      open
      title={isEdit ? '案件を編集' : '案件を作る'}
      busy={submitting}
      error={formError ?? undefined}
      confirmLabel={isEdit ? '更新' : '作成'}
      cancelLabel="キャンセル"
      onConfirm={() => { return handleSubmit() }}
      onCancel={onClose}
    >
      <div ref={formRef} onInput={() => setFieldErrors({})}><DialogColumns summary={<DialogFormRow>
        <Field label="案件名" htmlFor={nameId} error={fieldErrors.name} required>
          <SaveErrorField names={["name"]}><TextField id={nameId} value={name} onChange={(event) => setName(event.target.value)} placeholder="例：無料体験申込" /></SaveErrorField>
        </Field>
        <Field label="説明" htmlFor={descriptionId}>
          <SaveErrorField names={["description"]}><TextArea id={descriptionId} value={description} onChange={(event) => setDescription(event.target.value)} rows={2} placeholder="案件の説明" /></SaveErrorField>
        </Field>
        <Field label="報酬額（円）" htmlFor={rewardAmountId} error={fieldErrors.rewardAmount}>
          <SaveErrorField names={["rewardAmount", "reward_amount"]}><NumberInput unit="円" id={rewardAmountId} type="number" min={0} step={1} value={rewardAmount} onChange={(event) => setRewardAmount(event.target.value)} placeholder="例：3000" /></SaveErrorField>
        </Field>
        <Field label="成果承認時の付与マイル" htmlFor={rewardMilesId} error={fieldErrors.rewardMiles} note="承認された紹介1件ごとに紹介者へ付与します">
          <SaveErrorField names={["rewardMiles", "reward_miles"]}><NumberInput id={rewardMilesId} type="number" min={0} step={1} value={rewardMiles} onChange={(event) => setRewardMiles(event.target.value)} placeholder="例：500" /></SaveErrorField>
        </Field>
        <Field label="公開状態">
          <SaveErrorField names={["isActive", "is_active"]}>
            <RadioCardGroup legend="公開状態" columns={2}>
              <RadioCard
                variant="form"
                name={publishName}
                value="draft"
                checked={!isActive}
                onChange={() => setIsActive(false)}
                title="下書き"
                note="紹介リンクには出ません。あとから公開できます"
              />
              <RadioCard
                variant="form"
                name={publishName}
                value="active"
                checked={isActive}
                onChange={() => setIsActive(true)}
                title="公開中"
                note="保存するとすぐに紹介リンクに出ます"
              />
            </RadioCardGroup>
          </SaveErrorField>
        </Field>
      </DialogFormRow>}>
        <DialogFormRow>
          <div><Field label="誘導 LINE アカウント" required error={fieldErrors.lineAccountId}><SaveErrorField names={["lineAccountId", "line_account_id"]}><EntitySelect
            kind="line_account" aria-label="誘導 LINE アカウント"
            noun="LINE アカウント"
            candidatesStatus={accountsStatus}
            onRetryCandidates={onRetryAccounts}
            value={lineAccountId}
            onChange={(value) => { setLineAccountId(value); if (value) setFieldErrors((current) => (current.lineAccountId ? { ...current, lineAccountId: undefined } : current)) }}
            options={[{ value: '', label: 'LINE アカウントを選ぶ' }, ...accounts.map((acc) => ({ ...entityOptionMetadata(acc), value: acc.id, label: acc.name }))]}
            className="w-full"
            size="full"
          /></SaveErrorField></Field></div>
          <div>
            <span className="text-ink-secondary mb-1 block text-xs font-medium">タグ</span>
            <SaveErrorField names={["tagId"]}><EntityKindField
              kind="tag"
              label="タグ"
              accountId={lineAccountId || null}
              value={tagId}
              onChange={(value) => setTagId(value)}
              clearable
              placeholder="（選択しない）"
              options={[
                ...accountTags,
                ...(tagIdStale ? [{ id: tagId, name: `${staleTagName ?? tagId}（このアカウントでは使えません）` }] : []),
              ]}
            /></SaveErrorField>
          </div>
          <div>
            <span className="text-ink-secondary mb-1 block text-xs font-medium">シナリオ</span>
            <SaveErrorField names={["scenarioId"]}><EntityKindField
              kind="scenario"
              label="シナリオ"
              accountId={lineAccountId || null}
              value={scenarioId}
              onChange={(value) => setScenarioId(value)}
              clearable
              placeholder="（選択しない）"
              options={[
                ...accountScenarios,
                ...(scenarioIdStale ? [{ id: scenarioId, name: `${staleScenarioName ?? scenarioId}（このアカウントでは使えません）` }] : []),
              ]}
            /></SaveErrorField>
          </div>
          {isEdit && termsFailed ? (
            <p className="text-ink-secondary text-xs" role="status">
              数える期間・上限・受付の期間を読み込めませんでした。このまま保存しても、これらは変わりません。{' '}
              <button type="button" className="font-semibold underline" onClick={() => setTermsAttempt((n) => n + 1)}>もう一度読み込む</button>
            </p>
          ) : null}
          <OfferTermsFields errors={fieldErrors} values={terms} onChange={setTerms} disabled={isEdit && !termsLoaded} />

        </DialogFormRow>
      </DialogColumns></div>
    </Dialog><OverlayDepthContext.Provider value={depth + 1}><UnsavedLeaveDialog open={guard.leaveTarget !== null} subject="案件の入力内容" busy={submitting} onConfirm={discardAndLeave} onCancel={guard.cancelLeave} /></OverlayDepthContext.Provider></SaveErrorScope>
  )
}
