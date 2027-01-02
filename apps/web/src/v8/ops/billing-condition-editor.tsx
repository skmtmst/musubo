'use client'

import Button from '@/components/shared/button'
import { useMemo, useState } from 'react'
import Select from '@/components/shared/select'
import { TextField } from '@/components/shared/text-field'
import DateField from '@/components/shared/date-field'
import { Field } from '@/components/shared/form-controls'
import Notice from '@/components/shared/notice'
import StatusBadge from '@/components/shared/status-badge'
import RadioCard, { RadioCardGroup } from '@/components/shared/radio-card'
import Toggle from '@/components/shared/toggle'
import { SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import {
  musuboConditionPreview,
  validateMusuboCondition,
  type MusuboConditionDefinition,
} from '@line-crm/shared'
import { isConflictResponse } from '@/components/shared/save-conflict'
import { ApiError } from '@/lib/api'
import { requestUnsavedAction } from '@/lib/unsaved-action'
import { FormLeaveGuard } from '@/components/shared/form-leave-guard'
import { opsErrorMessage } from '@/components/ops/ops-ui'
import styles from './billing-condition-editor.module.css'
import ListState from '@/components/shared/list-state'

type Condition = MusuboConditionDefinition & { conditionKey?: string }

interface Props {
  conditions: Condition[]
  /** 閲覧のみの人に、押せない理由を出す。 */
  lockedReason?: string
  canWrite: boolean
  /** 初めに開く条件。無ければ一番上。 */
  initialId?: string
  /** ほかの人の変更とぶつかった時に、最新の内容を読み直す。 */
  onReload?: (conditionKey?: string) => void
  /** まだ保存していない新しい条件をやめて、ほかの条件を開いた時。 */
  onDiscardNew?: () => void
  onSave: (definition: MusuboConditionDefinition) => Promise<void>
}

const money = (yen: number) => '¥' + new Intl.NumberFormat('ja-JP').format(yen)
const todayJst = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
const clone = (condition: MusuboConditionDefinition): MusuboConditionDefinition => ({
  ...condition,
  trialPeriod: { ...condition.trialPeriod },
  schedule: { ...condition.schedule },
})

/** 有効でも、承認の時に選べない・承認できない理由。 */
function unusableReason(condition: MusuboConditionDefinition): string {
  const today = todayJst()
  if (condition.approvalUseUntil && condition.approvalUseUntil < today) return '「承認に使える期限」が過ぎているので、承認の時に選べません。'
  if (condition.lineBasicDiscountPercent > 0 && condition.discountEndsOn && condition.discountEndsOn < today) return '「割引期間」の終了日が過ぎているので、この条件では承認できません。'
  return ''
}

export default function BillingConditionEditor({ conditions, initialId, lockedReason, canWrite, onSave, onReload, onDiscardNew }: Props) {
  const [selectedId, setSelectedId] = useState(conditions.find((condition) => condition.id === initialId)?.id ?? conditions[0]?.id ?? '')
  const selected = conditions.find((condition) => condition.id === selectedId) ?? conditions[0]
  const [draft, setDraft] = useState<MusuboConditionDefinition | null>(selected ? clone(selected) : null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [switchError, setSwitchError] = useState('')
  const [reloadNeeded, setReloadNeeded] = useState(false)
  const saveErrors = useSaveFormErrors()
  const preview = useMemo(() => {
    if (!draft) return null
    try { return musuboConditionPreview(draft) } catch { return null }
  }, [draft])

  const isNew = selected?.id === 'new-condition'
  const isNormal = selected?.conditionKey === 'normal'
  const changed = Boolean(draft && selected) && JSON.stringify(draft) !== JSON.stringify(clone(selected!))
  const dirty = !isNew && changed
  const unusable = selected && !isNew && selected.status === 'active' ? unusableReason(selected) : ''

  const change = (patch: Partial<MusuboConditionDefinition>) => {
    setDraft((current) => current ? { ...current, ...patch } : current)
    setError('')
  }
  const changePrice = (key: keyof MusuboConditionDefinition['schedule'], value: number) => {
    setDraft((current) => current ? { ...current, schedule: { ...current.schedule, [key]: value } } : current)
    setError('')
  }
  const choose = (condition: MusuboConditionDefinition) => {
    if (busy || condition.id === selectedId) return
    requestUnsavedAction(() => {
      if (isNew) onDiscardNew?.()
      setSelectedId(condition.id)
      setDraft(clone(condition))
      setError('')
      setSwitchError('')
      setReloadNeeded(false)
    })
  }
  const messageOf = (caught: unknown, fallback: string) => {
    setReloadNeeded(isConflictResponse(caught))
    return caught instanceof RangeError ? '入力された名称・料金・期間・会社名を確認してください。'
    : caught instanceof ApiError ? opsErrorMessage(caught) : fallback
  }
  const reload = reloadNeeded && onReload ? <Button size="compact" onClick={() => onReload(selected?.conditionKey)}>読み直す</Button> : undefined
  /** 有効・無効だけは、その場で保存する。まだ保存していない新しい条件では、保存する時に一緒に決まる。 */
  const switchStatus = async (active: boolean) => {
    if (!selected || busy) return
    const status = active ? 'active' : 'inactive'
    if (isNew) { change({ status }); return }
    setBusy(true)
    setSwitchError('')
    try { await onSave({ ...clone(selected), status }) }
    catch (caught) { if (!saveErrors.capture(caught)) setSwitchError(messageOf(caught, '切り替えられませんでした。時間をおいて、もう一度押してください。')) }
    finally { setBusy(false) }
  }
  const save = async () => {
    if (!draft || busy) return
    try {
      validateMusuboCondition(draft)
      setBusy(true)
      setError('')
      await onSave(draft)
    } catch (caught) {
      if (!saveErrors.capture(caught)) setError(messageOf(caught, '利用条件を保存できませんでした。時間をおいて再度お試しください。'))
    } finally {
      setBusy(false)
    }
  }

  return <SaveErrorScope errors={saveErrors}><div className={styles.page}>
    <FormLeaveGuard dirty={canWrite && changed} busy={busy} capture={false} />
    <div className={styles.columns}>
      <section className={styles.listCard} aria-labelledby="conditions-heading">
        <h2 id="conditions-heading">登録済みの条件</h2>
        <div className={styles.conditionList}>{conditions.length === 0 ? <ListState kind="empty" title="利用条件はまだありません" description="「新しい条件」から、会社へ付与する料金や無料期間を登録してください。" /> : <RadioCardGroup legend="登録済みの利用条件">
          {conditions.map((condition) => <RadioCard key={condition.id} name="billing-condition"
            value={condition.id} checked={condition.id === selectedId} onChange={() => choose(condition)}
            title={condition.id === 'new-condition' ? '新しい条件' : condition.internalName}
            note={`${condition.trialPeriod.value}${condition.trialPeriod.unit === 'months' ? 'か月' : '日'}無料・LINE基本料金${condition.lineBasicDiscountPercent}%オフ`}>
            {condition.id === 'new-condition' ? <StatusBadge tone="neutral" dot={false}>未保存</StatusBadge>
              : <StatusBadge tone={condition.status === 'active' ? 'success' : 'neutral'} dot={false}>
                {condition.status === 'active' ? '有効' : '停止中'}</StatusBadge>}
          </RadioCard>)}
        </RadioCardGroup>}</div>
        <p className={styles.help}>申込を承認する時は、「有効」の条件だけを選べます。変更は監査ログに残ります。</p>
      </section>
      {draft && <section className={styles.editorCard} aria-labelledby="editor-heading">
        <div className={styles.editorHeading}><h2 id="editor-heading">{draft.internalName || '新しい条件'}</h2>
          <span className={styles.switch}><span>有効化</span>
            <Toggle label="有効化" checked={draft.status === 'active'} lockedReason={lockedReason}
              disabled={!canWrite || busy || isNormal || dirty}
              disabledReason={isNormal ? '通常条件は、止められません。' : dirty ? '先に［変更を保存］を押してください。' : undefined}
              onChange={(next) => void switchStatus(next)} /></span></div>
        {switchError ? <div className={styles.message}><Notice tone="danger" role="alert" action={reload}>{switchError}</Notice></div>
          : unusable ? <div className={styles.message}><Notice tone="warn">{unusable}</Notice></div> : null}
        <fieldset className={styles.fields} disabled={!canWrite || busy}>
        <div className={styles.grid}>
          <Field label="名称（運営用）" optional={false}>
            <TextField value={draft.internalName} maxLength={80} onChange={(event) => change({ internalName: event.target.value })} /></Field>
          <Field label="無料期間（初回LINE有効化から）" optional={false}>
            <span className={styles.inlineFields}>
              <TextField type="number" aria-label="無料期間の長さ" min={1} max={draft.trialPeriod.unit === 'months' ? 12 : 365}
                value={draft.trialPeriod.value} onChange={(event) => change({ trialPeriod: { ...draft.trialPeriod, value: Number(event.target.value) } })} />
              <Select aria-label="無料期間の単位" size="content" value={draft.trialPeriod.unit}
                onChange={(value) => change({ trialPeriod: { unit: value as 'days' | 'months', value: draft.trialPeriod.value } })}
                options={[{ value: 'days', label: '日' }, { value: 'months', label: 'か月' }]} />
            </span></Field>
          <Field label="LINE基本料金の割引率" optional={false}>
            <span className={styles.percent}><TextField type="number" min={0} max={100} value={draft.lineBasicDiscountPercent}
              onChange={(event) => change({ lineBasicDiscountPercent: Number(event.target.value) })} /><span>%</span></span></Field>
          <Field label="割引期間" optional={false}>
            <Select aria-label="割引期間" size="full" value={draft.discountEndsOn === null ? 'forever' : 'date'}
              onChange={(value) => change({ discountEndsOn: value === 'forever' ? null : todayJst() })}
              options={[{ value: 'forever', label: '期限なし' }, { value: 'date', label: '終了日を指定' }]} />
            {draft.discountEndsOn !== null && <DateField value={draft.discountEndsOn}
              aria-label="割引終了日" onChange={(value) => change({ discountEndsOn: value })} />}
          </Field>
          <Field label="承認に使える期限" optional={false}>
            <Select aria-label="承認に使える期限" size="full" value={draft.approvalUseUntil === null ? 'forever' : 'date'}
              onChange={(value) => change({ approvalUseUntil: value === 'forever' ? null : todayJst() })}
              options={[{ value: 'forever', label: '期限なし' }, { value: 'date', label: '期限を指定' }]} />
            {draft.approvalUseUntil !== null && <DateField value={draft.approvalUseUntil}
              aria-label="承認に使える期限日" onChange={(value) => change({ approvalUseUntil: value })} />}
          </Field>
          <Field label="適用できる会社名" optional note="入力した場合、承認する会社名が一致するときだけ選べます。">
            <TextField value={draft.allowedCompanyName ?? ''} placeholder="特定の会社だけに使う場合"
              onChange={(event) => change({ allowedCompanyName: event.target.value || null })} />
          </Field>
          <Field label="割引対象" optional={false} note="統括機能・超過料金・その他オプションは対象外です。">
            <div className={styles.locked}>LINEアカウント基本料金のみ（固定）</div></Field>
        </div>
        <div className={styles.priceSection}>
          <h3>月額単価（税込）</h3>
          <p>通常料金を初期値として表示します。変更した単価は、この条件を承認後に適用する会社だけに使います。</p>
          <div className={styles.grid}>
            {([
              ['firstLineYen', 'LINE 1個目の基本料金'],
              ['secondToFifthLineYen', 'LINE 2〜5個目の基本料金（1個あたり）'],
              ['sixthToTenthLineYen', 'LINE 6〜10個目の基本料金（1個あたり）'],
              ['headquartersYen', '統括機能'],
              ['linkedAccountSlotYen', '追加連携枠（1枠あたり）'],
            ] as const).map(([key, label]) => <Field label={label} optional={false} key={key}>
              <span className={styles.yen}><TextField type="number" min={0} step={1} value={draft.schedule[key]}
                onChange={(event) => changePrice(key, Number(event.target.value))} /><span>円／月</span></span>
            </Field>)}
          </div>
        </div>
        </fieldset>
        <div className={styles.preview}><h3>料金プレビュー（月払い・税込）</h3>
          {preview ? <p>LINE 1個　{money(preview.oneLineMonthlyYen)}／月　　LINE 2個　{money(preview.twoLineMonthlyYen)}／月</p>
            : <p>入力を確認すると料金例を表示します。</p>}
          <small>2個目の料金には統括機能 {money(draft.schedule.headquartersYen)}（割引対象外）を含みます。</small>
        </div>
        <p className={styles.help}>保存後の変更は、承認済みの会社に自動で遡及しません。</p>
        {error && <Notice tone="danger" role="alert" action={reload}>{error}</Notice>}
        <div className={styles.footer}>{canWrite && !preview ? <span className={styles.unsaved} role="status">{draft.internalName.trim() ? '料金・期間・会社名を確認してください。' : '名称を入れると保存できます。'}</span>
          : dirty ? <span className={styles.unsaved}>保存していない変更があります</span> : null}
          <Button type="button" variant="primary" lockedReason={lockedReason} busy={busy} busyLabel="保存中…" disabled={!canWrite || !preview || (!isNew && !dirty)}
            onClick={() => void save()}>{isNew ? '保存する' : '変更を保存'}</Button></div>
      </section>}
    </div>
  </div></SaveErrorScope>
}
