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
import { COUPON_TYPES, COUPON_TYPE_LABELS } from '@line-crm/shared'
import { SaveErrorField } from '@/components/shared/save-form-errors'
import type { useFormErrors } from '@/lib/use-form-errors'
import type { CouponDraft } from './coupon-draft'
import styles from './edit.module.css'

const DISCOUNT_MODES = [
  { value: 'amount', label: '円引き' },
  { value: 'percent', label: '%引き' },
  { value: 'price', label: '割引前と割引後の値段' },
  { value: 'none', label: '設定なし' },
] as const
const CASHBACK_MODES = [
  { value: 'amount', label: '円で戻す' },
  { value: 'percent', label: '%で戻す' },
  { value: 'none', label: '設定なし' },
] as const

/**
 * 画像と特典。左に画像、右に クーポンタイプ → しかた（横並びの切り替え）→ 選んだ物の欄だけ。
 * 選んでいない欄の数は下書きに残し、保存では選んだ物だけを送る（couponDraftPayload）。
 */
export default function CouponSettings({ disabled = false, showTitle = true, draft, onChange, title, onTitleChange, titleRequirement, fields, image, lottery, onRemoveLottery }: {
  disabled?: boolean; /** 独立したクーポンの画面では、クーポン名を「名前とフォルダ」の段に出す。 */ showTitle?: boolean; draft: CouponDraft; onChange: (patch: Partial<CouponDraft>) => void
  title: string; onTitleChange: (title: string) => void
  titleRequirement: Pick<FormRequirement<unknown>, 'required'>
  fields: ReturnType<typeof useFormErrors>; image: ReactNode; lottery: boolean; onRemoveLottery: () => void
}) {
  const bind = (key: string) => ({ ...fields.bind(key), invalid: fields.invalid(key), ...(key === 'benefit' && fields.invalid(key) ? { 'aria-describedby': 'coupon-benefit-error' } : {}) })
  return <FormSection title="画像と特典" id="coupon-basics">
    <div className={styles.couponMediaBenefit} data-coupon-media-row>
      <Field label="画像" optional>{image}</Field>
      <fieldset className="contents" disabled={disabled}><div className={styles.couponBenefit} data-coupon-benefit>
        {showTitle ? <Field label="クーポン名" htmlFor="te-coupon-title" requirement={titleRequirement} error={fields.error('couponTitle')}>
          <SaveErrorField names={['couponTitle', 'title', 'coupon_title']}><TextField {...bind('couponTitle')} id="te-coupon-title" value={title} onChange={event => onTitleChange(event.target.value)} /></SaveErrorField>
        </Field> : null}
        {lottery ? <Field label="獲得条件" error={fields.error('lottery')} help="抽選には対応していません。条件なしへ変更してください。">
          <Select aria-label="獲得条件" {...bind('lottery')} value={lottery ? 'lottery' : 'none'} options={[{ value: 'none', label: '条件なし' }, ...(lottery ? [{ value: 'lottery', label: '抽選（保存済み・公開不可）' }] : [])]} onChange={value => { if (value === 'none') onRemoveLottery() }} />
        </Field> : null}
        <Field label="クーポンタイプ" required>
          <SaveErrorField names={['couponType', 'coupon_type']}><Select size="content" aria-label="クーポンタイプ" value={draft.couponType} onChange={value => onChange({ couponType: value as CouponDraft['couponType'] })}
            options={[...(draft.couponType === 'none' ? [{ value: 'none', label: '選んでください' }] : []), ...COUPON_TYPES.map(value => ({ value, label: COUPON_TYPE_LABELS[value] }))]} /></SaveErrorField>
        </Field>
        {draft.couponType === 'discount' ? <SaveErrorField names={['discount', 'discount.amountYen', 'discount.percent', 'discount.beforeYen', 'discount.afterYen']}><div className={styles.couponBenefitMode}>
          <Field label="割引のしかた" optional={false}>
            <SegmentedControl selectionMode="radio" equalWidth={false} fit="content" aria-label="割引の表示" value={draft.mode} onChange={mode => onChange({ mode })} options={[...DISCOUNT_MODES]} />
          </Field>
          {draft.mode === 'amount' ? <Field label="いくら引く" optional={false} htmlFor="te-coupon-amount">
            <NumberInput short {...bind('benefit')} id="te-coupon-amount" aria-label="円引きの金額" value={draft.amount} onChange={event => onChange({ amount: event.target.value })} unit="円" min={1} max={9999999} />
          </Field> : null}
          {draft.mode === 'percent' ? <Field label="何%引く" optional={false} htmlFor="te-coupon-percent">
            <NumberInput short {...bind('benefit')} id="te-coupon-percent" aria-label="割引率" value={draft.percent} onChange={event => onChange({ percent: event.target.value })} unit="%" min={1} max={99} />
          </Field> : null}
          {draft.mode === 'price' ? <SettingsFormRow layout="compact">
            <Field label="割引前" optional={false} htmlFor="te-coupon-before">
              <NumberInput short {...bind('benefit')} id="te-coupon-before" aria-label="割引前の金額" value={draft.before} onChange={event => onChange({ before: event.target.value })} unit="円" min={1} max={9999999} />
            </Field>
            <Field label="割引後" optional={false} htmlFor="te-coupon-after">
              <NumberInput short {...bind('benefit')} id="te-coupon-after" aria-label="割引後の金額" value={draft.after} onChange={event => onChange({ after: event.target.value })} unit="円" min={0} max={9999999} />
            </Field>
          </SettingsFormRow> : null}
        </div></SaveErrorField> : null}
        {draft.couponType === 'cashback' ? <SaveErrorField names={['cashback', 'cashback.amountYen', 'cashback.percent']}><div className={styles.couponBenefitMode}>
          <Field label="キャッシュバックのしかた" optional={false}>
            <SegmentedControl selectionMode="radio" aria-label="キャッシュバックの表示" value={draft.cashbackMode} onChange={cashbackMode => onChange({ cashbackMode })} options={[...CASHBACK_MODES]} />
          </Field>
          {draft.cashbackMode === 'amount' ? <Field label="いくら戻す" optional={false} htmlFor="te-coupon-cashback-amount">
            <NumberInput short {...bind('benefit')} id="te-coupon-cashback-amount" aria-label="キャッシュバックの金額" value={draft.cashbackAmount} onChange={event => onChange({ cashbackAmount: event.target.value })} unit="円" min={1} max={9999999} />
          </Field> : null}
          {draft.cashbackMode === 'percent' ? <Field label="何%戻す" optional={false} htmlFor="te-coupon-cashback-percent">
            <NumberInput short {...bind('benefit')} id="te-coupon-cashback-percent" aria-label="キャッシュバック率" value={draft.cashbackPercent} onChange={event => onChange({ cashbackPercent: event.target.value })} unit="%" min={1} max={100} />
          </Field> : null}
        </div></SaveErrorField> : null}
        {draft.couponType === 'discount' || draft.couponType === 'cashback' ? <FieldError id="coupon-benefit-error">{fields.error('benefit')}</FieldError> : null}
        {draft.couponType === 'cashback' ? <p className={styles.cardNote}>表示だけの設定です。お金を戻す処理は行いません（お店の運用で戻します）。</p> : null}
      </div></fieldset>
    </div>
    <fieldset className="contents" disabled={disabled}>
      <div className={styles.couponUseRow} data-coupon-use-row>
        <Field label="利用条件" htmlFor="te-coupon-conditions" optional count={{ value: draft.conditions.length, max: 30 }} error={fields.error('conditions')}>
          <SaveErrorField names={['conditions']}><TextField {...bind('conditions')} id="te-coupon-conditions" value={draft.conditions} onChange={event => onChange({ conditions: event.target.value })} placeholder="例：1,000円以上のお支払いで利用可能" /></SaveErrorField>
        </Field>
        <Field label="クーポンコード" optional>
          <SegmentedControl aria-label="クーポンコードの表示" value={draft.showCode ? 'show' : 'hide'} onChange={value => onChange({ showCode: value === 'show' })} options={[{ value: 'hide', label: '表示しない' }, { value: 'show', label: '表示する' }]} />
        </Field>
      </div>
      {draft.showCode ? <div className={styles.couponCode}><Field label="表示するコード" htmlFor="te-coupon-code" required error={fields.error('code')}>
        <SaveErrorField names={['code', 'code.text']}><TextField {...bind('code')} id="te-coupon-code" value={draft.code} onChange={event => onChange({ code: event.target.value })} /></SaveErrorField>
      </Field></div> : null}
    </fieldset>
  </FormSection>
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
