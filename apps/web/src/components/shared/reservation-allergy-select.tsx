'use client'

import { useEffect, useRef, useState } from 'react'
import { DEFAULT_ALLERGY_OPTIONS, type RestaurantReservationAllergy } from '@line-crm/shared'
import { api } from '@/lib/api'
import { canAdministerRole } from '@/lib/staff-role'
import MultiSelect from './multi-select'
import { Field } from './form-controls'
import Button from './button'
import { SaveErrorField } from './save-form-errors'

type Props = {
  accountId: string | null | undefined
  role: string | null | undefined
  values: RestaurantReservationAllergy[]
  onChange: (values: RestaurantReservationAllergy[]) => void
  disabled?: boolean
  id?: string
}

export default function ReservationAllergySelect(props: Props) {
  return <Field label="アレルギー"><SaveErrorField names={["allergies"]}><AllergyControl {...props} /></SaveErrorField></Field>
}

function AllergyControl({ accountId, role, values, onChange, disabled = false, id }: Props) {
  const [state, setState] = useState<{ accountId: string; options: string[]; version: number } | null>(null)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const [saving, setSaving] = useState(false)
  const latest = useRef({ accountId, role, values, onChange, disabled })
  latest.current = { accountId, role, values, onChange, disabled }
  const generation = useRef(0)
  const mounted = useRef(false)
  const creating = useRef<object | null>(null)
  useEffect(() => {
    mounted.current = true
    const epoch = ++generation.current
    const current = () => mounted.current && generation.current === epoch && latest.current.accountId === accountId
    creating.current = null
    setState(null); setError(''); setSaving(false)
    const cleanup = () => { mounted.current = false; generation.current++; creating.current = null }
    if (!accountId) return cleanup
    void Promise.resolve().then(() => api.accountSettings.getAllergyOptions(accountId)).then(result => {
      if (!result.success || !Array.isArray(result.data?.options)) throw new Error('read')
      if (current()) setState({ accountId, options: result.data.options, version: result.data.version })
    }).catch(() => { if (current()) setError('アレルギーの候補を読み込めませんでした。') })
    return cleanup
  }, [accountId, retry])
  const current = !accountId ? { accountId: null, options: [...DEFAULT_ALLERGY_OPTIONS], version: 0 } : state?.accountId === accountId ? state : null
  const createDisabledReason = !accountId && canAdministerRole(role) ? 'LINE未連携の店舗では共通候補を追加できません。標準候補から選んでください。' : undefined
  const create = async (query: string) => {
    const value = query.trim()
    if (!mounted.current || creating.current || !current || Boolean(createDisabledReason) || !role || disabled || !value) return
    if (value.length > 100 || latest.current.values.length >= 32) { setError('候補は100文字以内、選択は32件以内にしてください。'); return }
    const epoch = generation.current
    const token = {}
    creating.current = token
    const isCurrent = () => mounted.current && generation.current === epoch && latest.current.accountId === accountId
    const add = (kind: RestaurantReservationAllergy['kind']) => {
      const live = latest.current
      if (live.disabled || !live.role || live.values.some(item => item.kind === kind && item.value === value)) return
      if (live.values.length >= 32) { setError('選択できるアレルギーは32件までです。'); return }
      const next = [...live.values, { kind, value }]
      latest.current = { ...live, values: next }
      live.onChange(next)
    }
    if (!canAdministerRole(role)) { add('other'); creating.current = null; return }
    const targetAccount = current.accountId
    if (!targetAccount) { creating.current = null; return }
    setSaving(true); setError('')
    try {
      const options = [...new Set([...current.options, value])]
      const result = await api.accountSettings.saveAllergyOptions(targetAccount, options, current.version)
      if (!isCurrent()) return
      if (!result.success || !result.data) throw new Error('save')
      setState({ accountId: targetAccount, options, version: result.data.version })
      add('option')
    } catch { if (isCurrent()) setError('候補を追加できませんでした。読み直してもう一度お試しください。') }
    finally { if (creating.current === token) creating.current = null; if (isCurrent()) setSaving(false) }
  }
  const key = (item: RestaurantReservationAllergy) => JSON.stringify(item)
  const choices: RestaurantReservationAllergy[] = [...(current?.options ?? []).map(value => ({ kind: 'option' as const, value })), ...values]
  const options = [...new Map(choices.map(item => [key(item), item])).values()].map(item => ({ value: key(item), label: item.kind === 'other' ? `その他：${item.value}` : item.value }))
  return <>
    <MultiSelect id={id} aria-label="アレルギー" options={options} values={values.map(key)} onChange={keys => onChange(keys.map(item => JSON.parse(item) as RestaurantReservationAllergy))} disabled={disabled || !role || !current || saving} loading={Boolean(accountId && !current && !error)} placeholder="アレルギーを選ぶ" maxChips={32}
      createLabel={query => canAdministerRole(role) ? `「${query}」を候補に追加` : `「その他：${query}」として追加`}
      createDisabledReason={createDisabledReason} onCreate={query => { void create(query) }} />
    {createDisabledReason ? <p className="text-caption text-ink-faint">{createDisabledReason}</p> : null}
    {error && <p className="text-caption text-danger" role="alert">{error} <Button variant="text" size="inline" onClick={() => setRetry(value => value + 1)}>読み直す</Button></p>}
  </>
}
