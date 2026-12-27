'use client'

import { useState } from 'react'
import { opsCall } from '@/components/ops/ops-ui'
import Checkbox from '@/components/shared/checkbox'
import DateField from '@/components/shared/date-field'
import Dialog from '@/components/shared/dialog'
import { Field } from '@/components/shared/form-controls'
import Notice from '@/components/shared/notice'
import Radio, { RadioGroup } from '@/components/shared/radio'
import Select from '@/components/shared/select'
import { TextField } from '@/components/shared/text-field'
import styles from '@/v8/agency/agency.module.css'
import type { AgencyInfo, RewardChange, RewardMonth } from '@/v8/agency/api'
import { dayWord, monthWord, yen } from '@/v8/agency/words'
import type { RewardRate } from './rates-api'
import RewardFields, { rewardForm, rewardFormOk, rewardOf, rewardWord } from './reward-fields'

/** 保存できたら閉じる。できなかった時は、窓を開いたまま理由を出す。 */
function useSave(save: () => Promise<unknown>) {
  const [error, setError] = useState<string>()
  const submit = async () => {
    setError(undefined)
    const result = await opsCall(save().then(() => ({ success: true as const })))
    if (!result.success) setError(result.error)
  }
  return { error, onConfirm: submit }
}

/** 代理店を追加する。いまの代理店を渡した時は、情報を変える。 */
export function AgencyInfoDialog({ current, onSave, onClose }: { current?: AgencyInfo; onSave: (info: AgencyInfo) => Promise<unknown>; onClose: () => void }) {
  const [name, setName] = useState(current?.name ?? '')
  const [contact, setContact] = useState(current?.contactName ?? '')
  const [email, setEmail] = useState(current?.email ?? '')
  const save = useSave(() => onSave({ name: name.trim(), contactName: contact.trim(), email: email.trim() }))
  const ok = Boolean(name.trim() && contact.trim() && /^\S+@\S+\.\S+$/.test(email.trim()))
  return <Dialog open title={current ? '代理店の情報を変える' : '代理店を追加'} contentLayout="form" designWidth={480} cancelLabel="キャンセル" confirmLabel={current ? '変更する' : '追加して招待する'} onCancel={onClose} {...save}
    confirmDisabled={!ok} confirmDisabledReason="3つの欄を入れてください">
    <Field label="代理店の名前" required note="申し込みの画面で、お店にも見えます。"><TextField aria-label="代理店の名前" value={name} maxLength={80} onChange={(event) => setName(event.target.value)} /></Field>
    <Field label="担当者の名前" required><TextField aria-label="担当者の名前" value={contact} maxLength={80} onChange={(event) => setContact(event.target.value)} /></Field>
    <Field label="メールアドレス" required><TextField aria-label="メールアドレス" type="email" value={email} maxLength={254} onChange={(event) => setEmail(event.target.value)} /></Field>
    <Notice tone="info">{current ? 'メールアドレスを変えると、新しいアドレスに招待メールを送ります。前のアドレスでは入れなくなります。' : '登録リンクを作り、代理店の画面への招待メールを送ります。報酬は標準の条件で始まり、後から変えられます。'}</Notice>
  </Dialog>
}

/** 報酬の条件を変える。代理店を渡さない時は、標準の条件。 */
export function RewardDialog({ agencyName, current, standard, custom: initialCustom, onSave, onClose }: {
  agencyName?: string; current: RewardRate; standard?: RewardRate; custom?: boolean; onSave: (change: RewardChange) => Promise<unknown>; onClose: () => void
}) {
  const [custom, setCustom] = useState(agencyName === undefined || Boolean(initialCustom))
  const [form, setForm] = useState(rewardForm(current))
  const [reason, setReason] = useState('')
  const save = useSave(() => onSave(custom ? { ...rewardOf(form), reason: reason.trim() } : { useStandard: true, reason: reason.trim() }))
  const ok = !custom || rewardFormOk(form)
  return <Dialog open title={agencyName ? '報酬の条件を変える' : '標準の報酬を変える'} description={agencyName ?? '代理店の報酬'} contentLayout="form" designWidth={520}
    cancelLabel="キャンセル" confirmLabel="変更する" onCancel={onClose} {...save}
    confirmDisabled={!ok || !reason.trim()} confirmDisabledReason={ok ? '変える理由を入れてください' : '割合と期間を確かめてください'}>
    {agencyName && standard ? <RadioGroup label="報酬の決め方" className={styles.options}>
      <Radio name="reward-kind" checked={!custom} onChange={() => setCustom(false)}>{`標準を使う（${rewardWord(standard)}）`}</Radio>
      <Radio name="reward-kind" checked={custom} onChange={() => setCustom(true)}>この代理店だけ変える</Radio>
    </RadioGroup> : null}
    {custom ? <RewardFields value={form} onChange={setForm} /> : null}
    <Field label="変える理由" required note="運営の操作の記録に残ります。"><TextField aria-label="変える理由" value={reason} maxLength={200} onChange={(event) => setReason(event.target.value)} /></Field>
    <Notice tone="info">{current.percent == null ? '今月の入金から計算します。もう終わった月は計算しません。' : '次の月の入金から変わります。今月と、もう確定した月は変わりません。'}</Notice>
  </Dialog>
}

/** 契約先に付いた代理店を直す。電話で申し込んだ時や、付け間違えた時に使う。 */
export function AgencyAssignDialog({ tenantName, current, agencies, onSave, onClose }: {
  tenantName: string; current: string; agencies: Array<{ id: string; name: string }>
  onSave: (input: { agencyId: string | null; reason: string; told: boolean }) => Promise<unknown>; onClose: () => void
}) {
  const [agency, setAgency] = useState(current)
  const [reason, setReason] = useState('')
  const [told, setTold] = useState(false)
  const save = useSave(() => onSave({ agencyId: agency || null, reason: reason.trim(), told }))
  return <Dialog open title="代理店を変える" description={tenantName} contentLayout="form" designWidth={480} cancelLabel="キャンセル" confirmLabel="変更する" onCancel={onClose} {...save}
    confirmDisabled={agency === current || !reason.trim() || Boolean(agency && !told)} confirmDisabledReason={agency === current ? '別の代理店を選んでください' : !reason.trim() ? '変える理由を入れてください' : 'お店に話してから、印を付けてください'}>
    <Field label="代理店" required><Select aria-label="代理店" size="full" value={agency} onChange={setAgency} options={[{ value: '', label: '代理店なし' }, ...agencies.map((row) => ({ value: row.id, label: row.name }))]} /></Field>
    <Field label="変える理由" required note="運営の操作の記録に残ります。"><TextField aria-label="変える理由" value={reason} maxLength={200} onChange={(event) => setReason(event.target.value)} /></Field>
    {agency ? <Checkbox checked={told} onCheckedChange={setTold}>代理店に会社名・契約の状況・お支払い額が伝わることを、お店に話しました</Checkbox> : null}
    <Notice tone="info">次の月の入金から、新しい代理店の報酬になります。今月までの分は、前の代理店のままです。</Notice>
  </Dialog>
}

export function PaidDialog({ agencyName, month, onSave, onClose }: { agencyName: string; month: RewardMonth; onSave: (paidOn: string) => Promise<unknown>; onClose: () => void }) {
  const [paidOn, setPaidOn] = useState(new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date()))
  const save = useSave(() => onSave(paidOn))
  return <Dialog open title="支払い済みにしますか？" description={`${agencyName}・${monthWord(month.month)}`} designWidth={440} contentLayout="form"
    cancelLabel="キャンセル" confirmLabel="支払い済みにする" onCancel={onClose} {...save} confirmDisabled={!paidOn} confirmDisabledReason="振り込んだ日を入れてください">
    <p className={styles.amount}><strong>{yen(month.reward)}</strong>（税抜き）</p>
    <Field label="振り込んだ日" required><DateField aria-label="振り込んだ日" value={paidOn} onChange={setPaidOn} /></Field>
    <Notice tone="info">{`銀行で振り込んだ後に押してください。代理店の画面にも「支払い済み」と出ます。予定日は ${dayWord(month.payOn)} です。`}</Notice>
  </Dialog>
}

export function UnpaidDialog({ agencyName, month, onSave, onClose }: { agencyName: string; month: RewardMonth; onSave: (reason: string) => Promise<unknown>; onClose: () => void }) {
  const [reason, setReason] = useState('')
  const save = useSave(() => onSave(reason.trim()))
  return <Dialog open title="支払い済みを取り消しますか？" description={`${agencyName}・${monthWord(month.month)}・${yen(month.reward)}`} designWidth={440} contentLayout="form"
    cancelLabel="キャンセル" confirmLabel="取り消す" onCancel={onClose} {...save} confirmDisabled={!reason.trim()} confirmDisabledReason="取り消す理由を入れてください">
    <Field label="取り消す理由" required note="運営の操作の記録に残ります。"><TextField aria-label="取り消す理由" value={reason} maxLength={200} onChange={(event) => setReason(event.target.value)} /></Field>
    <Notice tone="info">「確定」に戻ります。代理店の画面の表示も戻ります。</Notice>
  </Dialog>
}
