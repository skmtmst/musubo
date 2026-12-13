'use client'

import type { ReactNode } from 'react'
import type { FormRequirement } from '@/lib/form-requirement'
import FormSection from '@/components/shared/form-section'
import { SettingsFormRow } from '@/components/shared/settings-form-card'
import { Field, FieldError } from '@/components/shared/form-controls'
import { TextArea, TextField } from '@/components/shared/text-field'
import NumberInput from '@/components/shared/number-field'
import Select from '@/components/shared/select'
import SegmentedControl from '@/components/shared/segmented'
import Radio, { RadioGroup } from '@/components/shared/radio'
import { COUPON_TYPES, COUPON_TYPE_LABELS } from '@line-crm/shared'
import { SaveErrorField } from '@/components/shared/save-form-errors'
import type { useFormErrors } from '@/lib/use-form-errors'
import type { CouponDraft } from './coupon-draft'
import styles from './edit.module.css'

/** タイプごとの 1 行。選んでいない行の欄は灰色で入力できない（Pen クーポン独立_v01 1B-2・1B-3）。 */
function ChoiceRow({ name, label, checked, onSelect, children }: { name: string; label: string; checked: boolean; onSelect: () => void; children?: ReactNode }) {
  return <div className={styles.couponChoice}>
    <Radio name={name} checked={checked} onChange={onSelect}>{label}</Radio>
    {children}
  </div>
}

export default function CouponSettings({ disabled = false, showTitle = true, draft, onChange, title, onTitleChange, titleRequirement, fields, image, lottery, onRemoveLottery }: {
  disabled?: boolean; /** 独立したクーポンの画面では、クーポン名を「名前とフォルダ」の段に出す。 */ showTitle?: boolean; draft: CouponDraft; onChange: (patch: Partial<CouponDraft>) => void
  title: string; onTitleChange: (title: string) => void
  titleRequirement: Pick<FormRequirement<unknown>, 'required'>
  fields: ReturnType<typeof useFormErrors>; image: ReactNode; lottery: boolean; onRemoveLottery: () => void
}) {
  const bind = (key: string) => ({ ...fields.bind(key), invalid: fields.invalid(key), ...(key === 'benefit' && fields.invalid(key) ? { 'aria-describedby': 'coupon-benefit-error' } : {}) })
  const hasFields = showTitle || lottery
  return <>
    <FormSection title={showTitle ? '基本設定' : '画像'} id="coupon-basics">
      {hasFields ? <SettingsFormRow layout="media-fields">
        {image}
        <div className={styles.couponFields}><fieldset className="contents" disabled={disabled}>
          {showTitle ? <Field label="クーポン名" htmlFor="te-coupon-title" requirement={titleRequirement} error={fields.error('couponTitle')}>
            <SaveErrorField names={['couponTitle', 'title', 'coupon_title']}><TextField {...bind('couponTitle')} id="te-coupon-title" value={title} onChange={event => onTitleChange(event.target.value)} /></SaveErrorField>
          </Field> : null}
          {lottery ? <Field label="獲得条件" error={fields.error('lottery')} help="抽選には対応していません。条件なしへ変更してください。">
            <Select aria-label="獲得条件" {...bind('lottery')} value={lottery ? 'lottery' : 'none'} options={[{ value: 'none', label: '条件なし' }, ...(lottery ? [{ value: 'lottery', label: '抽選（保存済み・公開不可）' }] : [])]} onChange={value => { if (value === 'none') onRemoveLottery() }} />
          </Field> : null}
        </fieldset></div>
      </SettingsFormRow> : image}
    </FormSection>
    <fieldset className="contents" disabled={disabled}><FormSection title="特典と利用条件" id="coupon-benefit">
      <Field label="クーポンタイプ" required>
        <SaveErrorField names={['couponType', 'coupon_type']}><Select size="content" aria-label="クーポンタイプ" value={draft.couponType} onChange={value => onChange({ couponType: value as CouponDraft['couponType'] })}
          options={[...(draft.couponType === 'none' ? [{ value: 'none', label: '選んでください' }] : []), ...COUPON_TYPES.map(value => ({ value, label: COUPON_TYPE_LABELS[value] }))]} /></SaveErrorField>
      </Field>
      {draft.couponType === 'discount' ? <SaveErrorField names={['discount', 'discount.amountYen', 'discount.percent', 'discount.beforeYen', 'discount.afterYen']}><RadioGroup label="割引の表示" className={styles.couponChoices} aria-describedby={fields.invalid('benefit') ? 'coupon-benefit-error' : undefined}>
        <ChoiceRow name="coupon-discount" label="円引き" checked={draft.mode === 'amount'} onSelect={() => onChange({ mode: 'amount' })}>
          <NumberInput short {...(draft.mode === 'amount' ? bind('benefit') : {})} id="te-coupon-amount" aria-label="円引きの金額" disabled={draft.mode !== 'amount'} value={draft.amount} onChange={event => onChange({ amount: event.target.value })} unit="円" min={1} max={9999999} />
        </ChoiceRow>
        <ChoiceRow name="coupon-discount" label="%引き" checked={draft.mode === 'percent'} onSelect={() => onChange({ mode: 'percent' })}>
          <NumberInput short {...(draft.mode === 'percent' ? bind('benefit') : {})} id="te-coupon-percent" aria-label="割引率" disabled={draft.mode !== 'percent'} value={draft.percent} onChange={event => onChange({ percent: event.target.value })} unit="%" min={1} max={99} />
        </ChoiceRow>
        <ChoiceRow name="coupon-discount" label="打ち消し線" checked={draft.mode === 'price'} onSelect={() => onChange({ mode: 'price' })} />
        <div className={styles.couponChoiceSub}>
          <span className={styles.couponChoiceSubLabel}>割引前</span>
          <NumberInput short {...(draft.mode === 'price' ? bind('benefit') : {})} id="te-coupon-before" aria-label="割引前の金額" disabled={draft.mode !== 'price'} value={draft.before} onChange={event => onChange({ before: event.target.value })} unit="円" min={1} max={9999999} />
        </div>
        <div className={styles.couponChoiceSub}>
          <span className={styles.couponChoiceSubLabel}>割引後</span>
          <NumberInput short {...(draft.mode === 'price' ? bind('benefit') : {})} id="te-coupon-after" aria-label="割引後の金額" disabled={draft.mode !== 'price'} value={draft.after} onChange={event => onChange({ after: event.target.value })} unit="円" min={0} max={9999999} />
        </div>
        <ChoiceRow name="coupon-discount" label="設定なし" checked={draft.mode === 'none'} onSelect={() => onChange({ mode: 'none' })} />
      </RadioGroup></SaveErrorField> : null}
      {draft.couponType === 'cashback' ? <SaveErrorField names={['cashback', 'cashback.amountYen', 'cashback.percent']}><RadioGroup label="キャッシュバックの表示" className={styles.couponChoices} aria-describedby={fields.invalid('benefit') ? 'coupon-benefit-error' : undefined}>
        <ChoiceRow name="coupon-cashback" label="円キャッシュバック" checked={draft.cashbackMode === 'amount'} onSelect={() => onChange({ cashbackMode: 'amount' })}>
          <NumberInput short {...(draft.cashbackMode === 'amount' ? bind('benefit') : {})} aria-label="キャッシュバックの金額" disabled={draft.cashbackMode !== 'amount'} value={draft.cashbackAmount} onChange={event => onChange({ cashbackAmount: event.target.value })} unit="円" min={1} max={9999999} />
        </ChoiceRow>
        <ChoiceRow name="coupon-cashback" label="%キャッシュバック" checked={draft.cashbackMode === 'percent'} onSelect={() => onChange({ cashbackMode: 'percent' })}>
          <NumberInput short {...(draft.cashbackMode === 'percent' ? bind('benefit') : {})} aria-label="キャッシュバック率" disabled={draft.cashbackMode !== 'percent'} value={draft.cashbackPercent} onChange={event => onChange({ cashbackPercent: event.target.value })} unit="%" min={1} max={100} />
        </ChoiceRow>
        <ChoiceRow name="coupon-cashback" label="設定なし" checked={draft.cashbackMode === 'none'} onSelect={() => onChange({ cashbackMode: 'none' })} />
      </RadioGroup></SaveErrorField> : null}
      {draft.couponType === 'discount' || draft.couponType === 'cashback' ? <FieldError id="coupon-benefit-error">{fields.error('benefit')}</FieldError> : null}
      {draft.couponType === 'cashback' ? <p className={styles.cardNote}>表示だけの設定です。お金を戻す処理は行いません（お店の運用で戻します）。</p> : null}
      <Field label="利用条件" htmlFor="te-coupon-conditions" count={{ value: draft.conditions.length, max: 30 }} error={fields.error('conditions')}>
        <SaveErrorField names={['conditions']}><TextField {...bind('conditions')} id="te-coupon-conditions" value={draft.conditions} onChange={event => onChange({ conditions: event.target.value })} placeholder="例：1,000円以上のお支払いで利用可能" /></SaveErrorField>
      </Field>
      <SettingsFormRow layout="compact">
        <Field label="クーポンコード">
          <SegmentedControl aria-label="クーポンコードの表示" value={draft.showCode ? 'show' : 'hide'} onChange={value => onChange({ showCode: value === 'show' })} options={[{ value: 'hide', label: '表示しない' }, { value: 'show', label: '表示する' }]} />
        </Field>
        {draft.showCode ? <Field label="表示するコード" htmlFor="te-coupon-code" required error={fields.error('code')}>
          <SaveErrorField names={['code', 'code.text']}><TextField {...bind('code')} id="te-coupon-code" value={draft.code} onChange={event => onChange({ code: event.target.value })} /></SaveErrorField>
        </Field> : null}
      </SettingsFormRow>
    </FormSection></fieldset>

  </>
}

export function CouponGuide({ draft, onChange, fields }: {
  draft: CouponDraft; onChange: (patch: Partial<CouponDraft>) => void; fields: ReturnType<typeof useFormErrors>
}) {
  const bind = (key: string) => ({ ...fields.bind(key), invalid: fields.invalid(key) })
  return (
    <FormSection title="利用ガイド" id="coupon-guide">
      <Field label="使うときの説明" htmlFor="te-coupon-desc" required count={{ value: draft.instructions.length, max: 500 }} error={fields.error('instructions')}>
        <SaveErrorField names={['instructions', 'description']}><TextArea {...bind('instructions')} id="te-coupon-desc" rows={4} value={draft.instructions} onChange={event => onChange({ instructions: event.target.value })} /></SaveErrorField>
      </Field>
    </FormSection>
  )
}
