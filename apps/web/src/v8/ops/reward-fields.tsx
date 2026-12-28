import { Plus, X } from 'lucide-react'
import Button from '@/components/shared/button'
import { Field } from '@/components/shared/form-controls'
import IconButton from '@/components/shared/icon-button'
import NumberInput from '@/components/shared/number-field'
import Radio, { RadioGroup } from '@/components/shared/radio'
import { type RewardRate } from '@/v8/agency/public/kit/index'
import styles from '@/v8/agency/agency.module.css'

const MAX_TIERS = 4
export type RewardForm = { percent: string; base: RewardRate['base']; months: string | null; tiers: Array<{ from: string; percent: string }> }

const percentOk = (value: string) => /^\d{1,3}(\.\d)?$/.test(value) && Number(value) <= 100
export const rewardForm = (rate?: RewardRate): RewardForm => ({
  percent: rate?.percent == null ? '' : String(rate.percent), base: rate?.base ?? 'basic', months: rate?.months == null ? null : String(rate.months),
  tiers: (rate?.tiers ?? []).map((tier) => ({ from: String(tier.from), percent: String(tier.percent) })),
})
/** 足りない所・合わない所を1つだけ返す。無い時は null。 */
export function rewardFormError(form: RewardForm): string | null {
  if (!percentOk(form.percent)) return '報酬の割合を入れてください'
  if (form.months !== null && !(/^\d{1,2}$/.test(form.months) && Number(form.months) >= 1 && Number(form.months) <= 60)) return 'か月の数は 1〜60 で入れてください'
  let from = 1; let percent = Number(form.percent)
  for (const tier of form.tiers) {
    if (!/^\d{1,4}$/.test(tier.from) || Number(tier.from) <= from) return '紹介の数は、上の段より大きくしてください'
    if (!percentOk(tier.percent) || Number(tier.percent) <= percent) return '割合は、上の段より大きくしてください'
    from = Number(tier.from); percent = Number(tier.percent)
  }
  return null
}
export const rewardOf = (form: RewardForm): RewardRate => ({
  percent: Number(form.percent), base: form.base, months: form.months === null ? null : Number(form.months),
  tiers: form.tiers.map((tier) => ({ from: Number(tier.from), percent: Number(tier.percent) })),
})

/** 報酬の条件の欄。代理店報酬を作る窓と、変える窓で同じ物を使う。 */
export default function RewardFields({ value, onChange }: { value: RewardForm; onChange: (value: RewardForm) => void }) {
  const setTier = (index: number, change: Partial<RewardForm['tiers'][number]>) => onChange({ ...value, tiers: value.tiers.map((tier, at) => at === index ? { ...tier, ...change } : tier) })
  const last = value.tiers.at(-1)
  const addTier = () => onChange({ ...value, tiers: [...value.tiers, { from: String(last ? Number(last.from) + 5 : 5), percent: '' }] })
  return <>
    <Field label="報酬の割合" required note="入金が確認できた額（税抜き）に掛けます。"><NumberInput aria-label="報酬の割合" unit="%" type="number" min={0} max={100} step={0.1} value={value.percent} onChange={(event) => onChange({ ...value, percent: event.target.value })} /></Field>
    <Field label="紹介の数で上げる" note="毎月1日の、契約中の紹介先の数で、その月の割合が決まります。">
      <div className={styles.tiers}>
        {value.tiers.map((tier, index) => <div className={styles.tier} key={index}>
          <NumberInput short aria-label={`${index + 1}つ目の段の紹介の数`} unit="社から" type="number" step={1} value={tier.from} onChange={(event) => setTier(index, { from: event.target.value })} />
          <NumberInput short aria-label={`${index + 1}つ目の段の割合`} unit="%" type="number" step={0.1} value={tier.percent} onChange={(event) => setTier(index, { percent: event.target.value })} />
          <IconButton aria-label={`${index + 1}つ目の段を消す`} onClick={() => onChange({ ...value, tiers: value.tiers.filter((_, at) => at !== index) })}><X size={16} aria-hidden="true" /></IconButton>
        </div>)}
        {value.tiers.length < MAX_TIERS ? <div><Button variant="text" size="compact" onClick={addTier}><Plus size={16} aria-hidden="true" />段を足す</Button></div> : null}
      </div>
    </Field>
    <Field label="対象の料金" required note="基本料金は、LINEと統括の料金です。友だちの追加などは入りません。"><RadioGroup label="対象の料金" className={styles.options}>
      <Radio name="reward-base" checked={value.base === 'basic'} onChange={() => onChange({ ...value, base: 'basic' })}>基本料金だけ</Radio>
      <Radio name="reward-base" checked={value.base === 'all'} onChange={() => onChange({ ...value, base: 'all' })}>利用料ぜんぶ</Radio>
    </RadioGroup></Field>
    <Field label="報酬が続く期間" required><RadioGroup label="報酬が続く期間" className={styles.options}>
      <Radio name="reward-months" checked={value.months === null} onChange={() => onChange({ ...value, months: null })}>契約が続く間ずっと</Radio>
      <Radio name="reward-months" checked={value.months !== null} onChange={() => onChange({ ...value, months: '12' })}>はじめの何か月か</Radio>
    </RadioGroup></Field>
    {value.months !== null ? <Field label="か月の数" required note="初めの入金から数えます。年払いは、この月数の分だけを対象にします。"><NumberInput aria-label="か月の数" unit="か月" type="number" min={1} max={60} step={1} value={value.months} onChange={(event) => onChange({ ...value, months: event.target.value })} /></Field> : null}
  </>
}
