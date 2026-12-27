import { Field } from '@/components/shared/form-controls'
import NumberInput from '@/components/shared/number-field'
import Radio, { RadioGroup } from '@/components/shared/radio'
import type { RewardRate } from './rates-api'
import { baseWord, periodWord } from '@/v8/agency/words'
import styles from '@/v8/agency/agency.module.css'

export type RewardForm = { percent: string; base: RewardRate['base']; months: string | null }

export const rewardForm = (rate: RewardRate): RewardForm => ({ percent: rate.percent == null ? '' : String(rate.percent), base: rate.base, months: rate.months == null ? null : String(rate.months) })
export const rewardFormOk = (form: RewardForm) => /^\d{1,3}(\.\d)?$/.test(form.percent) && Number(form.percent) <= 100
  && (form.months === null || (/^\d{1,2}$/.test(form.months) && Number(form.months) >= 1 && Number(form.months) <= 60))
export const rewardOf = (form: RewardForm): RewardRate => ({ percent: Number(form.percent), base: form.base, months: form.months === null ? null : Number(form.months) })
export const rewardWord = (rate: RewardRate) => rate.percent == null ? '未設定' : `${rate.percent}%・${baseWord(rate)}・${periodWord(rate)}`

/** 報酬の条件の3つの欄。標準を決める窓と、代理店ごとに変える窓で同じ物を使う。 */
export default function RewardFields({ value, onChange }: { value: RewardForm; onChange: (value: RewardForm) => void }) {
  return <>
    <Field label="報酬の割合" required note="入金が確認できた額（税抜き）に掛けます。"><NumberInput aria-label="報酬の割合" unit="%" type="number" min={0} max={100} step={0.1} value={value.percent} onChange={(event) => onChange({ ...value, percent: event.target.value })} /></Field>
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
