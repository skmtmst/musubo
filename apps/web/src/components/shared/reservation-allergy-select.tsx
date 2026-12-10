'use client'

import { useEffect, useRef, useState } from 'react'
import { DEFAULT_ALLERGY_OPTIONS, restaurantReservationAllergyLabels, type RestaurantReservationAllergy } from '@line-crm/shared'
import { api } from '@/lib/api'
import { canAdministerRole } from '@/lib/staff-role'
import Button from './button'
import { Field } from './form-controls'
import MultiSelect from './multi-select'
import { SaveErrorField } from './save-form-errors'
import { TextField } from './text-field'

type Props = {
  accountId?: string | null
  role?: string | null
  values: RestaurantReservationAllergy[]
  onChange: (values: RestaurantReservationAllergy[]) => void
  readOnly?: boolean
  disabled?: boolean
}

/** 予約の構造化値を保ち、友だち情報と同じアカウントの候補を選ぶ。 */
export default function ReservationAllergySelect({ accountId, role, values, onChange, readOnly = false, disabled = false }: Props) {
  const [loaded, setLoaded] = useState<{ accountId: string; options: string[]; version: number } | null>(null)
  const [error, setError] = useState('')
  const [retryable, setRetryable] = useState(false)
  const [retry, setRetry] = useState(0)
  const [saving, setSaving] = useState(false)
  const epoch = useRef(0)
  const creating = useRef(false)
  const latest = useRef({ accountId, role, values, onChange, readOnly, disabled })
  latest.current = { accountId, role, values, onChange, readOnly, disabled }
  useEffect(() => {
    const ticket = ++epoch.current
    setLoaded(null); setError(''); setRetryable(false); setSaving(false); creating.current = false
    if (!accountId || readOnly) return
    void Promise.resolve().then(() => api.accountSettings.getAllergyOptions(accountId)).then(result => {
      if (!result.success || !Array.isArray(result.data?.options)) throw new Error('options')
      if (epoch.current === ticket) setLoaded({ accountId, ...result.data })
    }).catch(() => { if (epoch.current === ticket) { setError('アレルギーの候補を読み込めませんでした。'); setRetryable(true) } })
    return () => { epoch.current++ }
  }, [accountId, readOnly, retry])
  const options = accountId ? (loaded?.accountId === accountId ? loaded.options : null) : [...DEFAULT_ALLERGY_OPTIONS]
  const editable = !readOnly && !disabled && (role === 'owner' || role === 'admin' || role === 'staff')
  const key = (item: RestaurantReservationAllergy) => JSON.stringify([item.kind, item.value])
  const choices = [...new Map([...(options ?? []).map(value => ({ kind: 'option' as const, value })), ...values].map(item => [key(item), item])).values()]
  const change = (next: RestaurantReservationAllergy[]) => {
    const live = latest.current
    if (live.readOnly || live.disabled || !['owner','admin','staff'].includes(live.role ?? '')) return
    if (next.length > 32) { setRetryable(false); setError('選択できるアレルギーは32件までです。'); return }
    next = [...new Map(next.map(item => [key(item), item])).values()]
    latest.current = { ...live, values: next }
    live.onChange(next)
  }
  const create = async (query: string) => {
    const value = query.trim()
    if (!editable || !options || creating.current || !value) return
    if (value.length > 100 || values.length >= 32) { setRetryable(false); setError('候補は100文字以内、選択は32件以内にしてください。'); return }
    const admin = canAdministerRole(role)
    if (admin && (!accountId || !loaded)) return
    const ticket = epoch.current
    creating.current = true
    setError('')
    if (!admin) { change([...latest.current.values, {kind:'other',value}]); creating.current = false; return }
    setSaving(true)
    try {
      const next = [...new Set([...options, value])]
      const result = await api.accountSettings.saveAllergyOptions(accountId!, next, loaded!.version)
      if (epoch.current !== ticket || latest.current.accountId !== accountId) return
      if (!result.success || !result.data) throw new Error('save')
      setLoaded({accountId:accountId!,options:next,version:result.data.version})
      change([...latest.current.values, {kind:'option',value}])
    } catch {
      if (epoch.current === ticket) { setError('候補を追加できませんでした。読み直してもう一度お試しください。'); setRetryable(true) }
    } finally {
      if (epoch.current === ticket) { creating.current = false; setSaving(false) }
    }
  }
  if (readOnly) return <Field label="アレルギー"><TextField aria-label="アレルギー" readOnly value={restaurantReservationAllergyLabels(values).join('、') || '未設定'} /></Field>
  const unlinkedAdmin = !accountId && canAdministerRole(role)
  return <Field label="アレルギー">
    <SaveErrorField names={['allergies']}><MultiSelect aria-label="アレルギー" options={choices.map(item => ({ value:key(item),label:restaurantReservationAllergyLabels([item])[0] }))}
      values={values.map(key)} onChange={keys => change(keys.flatMap(id => choices.filter(item => key(item) === id)))}
      disabled={!editable || !options || saving} loading={Boolean(accountId && !options && !error)} placeholder="アレルギーを選ぶ"
      onCreate={unlinkedAdmin ? undefined : query => { void create(query) }} createLabel={query => canAdministerRole(role) ? `「${query}」を候補に追加` : `「その他：${query}」として追加`} /></SaveErrorField>
    {unlinkedAdmin ? <p className="text-caption text-ink-faint">LINE未連携の店舗では共通候補を追加できません。標準候補から選んでください。</p> : null}
    {error ? <p role="alert" className="text-caption text-danger">{error} {retryable ? <Button variant="text" size="inline" onClick={() => setRetry(n => n + 1)}>読み直す</Button> : null}</p> : null}
  </Field>
}

/** 旧メモは一つの「その他」として残し、勝手に区切って食材にしない。 */
export function reservationAllergies(reservation: { allergies?: RestaurantReservationAllergy[] | null; allergy_note: string | null }): RestaurantReservationAllergy[] {
  return reservation.allergies ?? (reservation.allergy_note?.trim() ? [{ kind:'other', value:reservation.allergy_note.trim() }] : [])
}
