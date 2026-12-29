'use client'

import { useEffect, useState } from 'react'
import { opsCall } from '@/components/ops/ops-ui'
import Button from '@/components/shared/button'
import Checkbox from '@/components/shared/checkbox'
import DateField from '@/components/shared/date-field'
import Dialog from '@/components/shared/dialog'
import { Field } from '@/components/shared/form-controls'
import Notice from '@/components/shared/notice'
import EntitySelect from '@/components/shared/entity-select'
import { TextField } from '@/components/shared/text-field'
import styles from '@/v8/agency/agency.module.css'
import { type AgencyInfo, type PatternInput, type RewardMonth, type RewardPattern, type RewardRate, dayWord, loadPatterns, monthWord, periodChangeWord, rateWord, tierWord, yen } from '@/v8/agency/public/kit/index'
import RewardFields, { rewardForm, rewardFormError, rewardOf } from './reward-fields'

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

function usePatterns(skip = false) {
  const [patterns, setPatterns] = useState<RewardPattern[] | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => { if (!skip) loadPatterns().then(setPatterns, () => setFailed(true)) }, [skip])
  return { patterns, failed }
}

/** 代理店を追加する。いまの代理店を渡した時は、情報を変える。 */
export function AgencyInfoDialog({ current, onSave, onClose }: { current?: AgencyInfo; onSave: (info: AgencyInfo & { patternId: string | null }) => Promise<unknown>; onClose: () => void }) {
  const [name, setName] = useState(current?.name ?? '')
  const [contact, setContact] = useState(current?.contactName ?? '')
  const [email, setEmail] = useState(current?.email ?? '')
  const { patterns, failed } = usePatterns(Boolean(current))
  const [chosen, setChosen] = useState<string | null>(null)
  const pattern = chosen ?? patterns?.find((row) => row.standard)?.id ?? ''
  const waiting = !current && !patterns
  const save = useSave(() => onSave({ name: name.trim(), contactName: contact.trim(), email: email.trim(), patternId: pattern || null }))
  const ok = Boolean(name.trim() && contact.trim() && /^\S+@\S+\.\S+$/.test(email.trim()))
  return <Dialog open title={current ? '代理店の情報を変える' : '代理店を追加'} contentLayout="form" designWidth={480} cancelLabel="キャンセル" confirmLabel={current ? '変更する' : '追加してリンクを作る'} onCancel={onClose} {...save}
    confirmDisabled={!ok || waiting} confirmDisabledReason={!ok ? '3つの欄を入れてください' : failed ? '代理店報酬を読み込めませんでした。閉じて、もう一度開いてください' : '代理店報酬を読み込んでいます'}>
    <Field label="代理店の名前" required note="申し込みの画面で、お店にも見えます。"><TextField aria-label="代理店の名前" value={name} maxLength={80} onChange={(event) => setName(event.target.value)} /></Field>
    <Field label="担当者の名前" required><TextField aria-label="担当者の名前" value={contact} maxLength={80} onChange={(event) => setContact(event.target.value)} /></Field>
    <Field label="メールアドレス" required><TextField aria-label="メールアドレス" type="email" value={email} maxLength={254} onChange={(event) => setEmail(event.target.value)} /></Field>
    {current ? null : failed ? <Notice tone="danger">代理店報酬を読み込めませんでした。閉じて、もう一度開いてください。</Notice>
      : patterns?.length ? <Field label="代理店報酬" required><PatternChoice patterns={patterns} value={pattern} onChange={setChosen} /></Field>
      : patterns ? <NoPattern /> : null}
    <Notice tone="info">{current ? 'メールアドレスを変えると、新しいアドレスに招待メールを送ります。前のアドレスでは入れなくなります。' : 'この代理店だけの登録リンクを作り、代理店の画面への招待メールを送ります。'}</Notice>
  </Dialog>
}

/** 代理店報酬を1つ選ぶ。数が増えても場所を取らないように、プルダウンで選び、選んだ物の中身だけを下に出す。 */
function PatternChoice({ patterns, value, onChange }: { patterns: RewardPattern[]; value: string; onChange: (id: string) => void }) {
  const chosen = patterns.find((row) => row.id === value)
  return <div className={styles.choice}>
    <EntitySelect aria-label="代理店報酬" noun="代理店報酬" size="full" value={value} onChange={onChange} hideSelectedMeta
      options={patterns.map((row) => ({ value: row.id, label: row.standard ? `${row.name}（標準）` : row.name, description: row.tiers.length ? `${rateWord(row)}・紹介が ${tierWord(row)}` : rateWord(row) }))} />
    {chosen ? <p className={styles.note}>{rateWord(chosen)}{chosen.tiers.length ? <><br />{`紹介が ${tierWord(chosen)}`}</> : null}</p> : null}
  </div>
}

function NoPattern() {
  return <Notice tone="warn" action={<Button size="compact" href="/ops/agencies?tab=patterns">代理店報酬を作る</Button>}>代理店報酬がまだありません。決めるまで、報酬は計算しません。</Notice>
}

/** 代理店の代理店報酬を替える。 */
export function AgencyPatternDialog({ agencyName, current, onSave, onClose }: {
  agencyName: string; current: { id: string; rate: RewardRate } | null; onSave: (input: { patternId: string; reason: string }) => Promise<unknown>; onClose: () => void
}) {
  const { patterns, failed } = usePatterns()
  const [picked, setPicked] = useState(current?.id ?? '')
  const [reason, setReason] = useState('')
  const save = useSave(() => onSave({ patternId: picked, reason: reason.trim() }))
  const same = !picked || picked === current?.id
  const verb = current ? '替える' : '選ぶ'
  const chosen = patterns?.find((row) => row.id === picked)
  const period = current && chosen && !same ? periodChangeWord(current.rate, chosen) : null
  return <Dialog open title={`代理店報酬を${verb}`} description={agencyName} contentLayout="form" designWidth={480} cancelLabel="キャンセル" confirmLabel={verb} onCancel={onClose} {...save}
    confirmDisabled={same || !reason.trim()} confirmDisabledReason={same ? (current ? '別の代理店報酬を選んでください' : '代理店報酬を選んでください') : `${verb}理由を入れてください`}>
    <Field label="代理店報酬" required>{failed ? <Notice tone="danger">代理店報酬を読み込めませんでした。閉じて、もう一度開いてください。</Notice> : patterns?.length === 0 ? <NoPattern /> : <PatternChoice patterns={patterns ?? []} value={picked} onChange={setPicked} />}</Field>
    {patterns?.length === 0 ? null : <Field label={`${verb}理由`} required note="運営の操作の記録に残ります。"><TextField aria-label={`${verb}理由`} value={reason} maxLength={200} onChange={(event) => setReason(event.target.value)} /></Field>}
    {period ? <Notice tone="warn">{period}</Notice> : null}
    <Notice tone="info">{current ? '次の月の入金から変わります。今月と、もう確定した月は変わりません。' : '今月の入金から計算します。もう終わった月は計算しません。'}</Notice>
  </Dialog>
}

/** 代理店報酬を作る・変える。from を渡した時は、その中身を写して始める。 */
export function PatternDialog({ current, from, first, onSave, onClose }: {
  current?: RewardPattern; from?: RewardPattern; first?: boolean; onSave: (input: PatternInput & { reason: string }) => Promise<unknown>; onClose: () => void
}) {
  const [name, setName] = useState(current?.name ?? (from ? `${from.name} のコピー` : ''))
  const [form, setForm] = useState(rewardForm(current ?? from))
  const [standard, setStandard] = useState(Boolean(first))
  const [reason, setReason] = useState('')
  const save = useSave(() => onSave({ ...rewardOf(form), name: name.trim(), standard: current?.standard || standard, reason: reason.trim() }))
  const period = current?.agencies && rewardFormError(form) === null ? periodChangeWord(current, rewardOf(form)) : null
  const problem = !name.trim() ? '代理店報酬の名前を入れてください' : rewardFormError(form) ?? (current && !reason.trim() ? '変える理由を入れてください' : null)
  return <Dialog open title={current ? '代理店報酬を変える' : '代理店報酬を作る'} contentLayout="form" designWidth={520}
    cancelLabel="キャンセル" confirmLabel={current ? '変更する' : '作る'} onCancel={onClose} {...save} confirmDisabled={problem !== null} confirmDisabledReason={problem ?? undefined}>
    <Field label="代理店報酬の名前" required note="運営だけに見えます。"><TextField aria-label="代理店報酬の名前" value={name} maxLength={40} placeholder="例：紹介が多い代理店" onChange={(event) => setName(event.target.value)} /></Field>
    <RewardFields value={form} onChange={setForm} />
    {current ? <Field label="変える理由" required note="運営の操作の記録に残ります。"><TextField aria-label="変える理由" value={reason} maxLength={200} onChange={(event) => setReason(event.target.value)} /></Field>
      : first ? null : <Checkbox checked={standard} onCheckedChange={setStandard}>標準にする（代理店を追加する時に、最初から選ばれます）</Checkbox>}
    {period ? <Notice tone="warn">{period}</Notice> : null}
    {current ? <Notice tone="info">{current.agencies ? `使っている代理店 ${current.agencies} 社の報酬が、次の月の入金から変わります。今月と、もう確定した月は変わりません。` : 'まだ使っている代理店はありません。'}</Notice> : null}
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
    <Field label="代理店" required><EntitySelect aria-label="代理店" noun="代理店" size="full" value={agency} onChange={setAgency} options={[{ value: '', label: '代理店なし' }, ...agencies.map((row) => ({ value: row.id, label: row.name }))]} /></Field>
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
