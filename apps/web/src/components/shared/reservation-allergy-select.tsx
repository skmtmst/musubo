'use client'

import { useEffect, useRef, useState } from 'react'
import { classifyAllergy, normalizeAllergen, DEFAULT_ALLERGY_OPTIONS, restaurantReservationAllergyLabels, type RestaurantReservationAllergy } from '@line-crm/shared'
import { api } from '@/lib/api'
import { canAdministerRole } from '@/lib/staff-role'
import Button from './button'
import { Field } from './form-controls'
import MultiSelect from './multi-select'
import { SaveErrorField } from './save-form-errors'
import { TextField } from './text-field'
import Notice from './notice'

type Props = {
  accountId?: string | null
  role?: string | null
  values: RestaurantReservationAllergy[]
  onChange: (values: RestaurantReservationAllergy[]) => void
  readOnly?: boolean
  disabled?: boolean
}

/** 予約の構造化値を保ち、友だち情報と同じアカウントの候補を選ぶ。 */
export default function ReservationAllergySelect(props: Props) {
  return <Field label="アレルギー"><SaveErrorField names={['allergies']}><AllergyControl {...props} /></SaveErrorField></Field>
}

function AllergyControl({ accountId, role, values, onChange, readOnly = false, disabled = false }: Props) {
  const canReadOptions = role === 'owner' || role === 'admin' || role === 'staff'
  const viewing = readOnly || !canReadOptions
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
    if (!accountId || viewing) return
    void Promise.resolve().then(() => epoch.current === ticket ? api.accountSettings.getAllergyOptions(accountId) : null).then(result => {
      if (!result) return
      if (!result.success || !Array.isArray(result.data?.options)) throw new Error('options')
      if (epoch.current === ticket) setLoaded({ accountId, ...result.data })
    }).catch(() => { if (epoch.current === ticket) { setError('アレルギーの候補を読み込めませんでした。'); setRetryable(true) } })
    return () => { epoch.current = ticket + 1 }
  }, [accountId, viewing, retry])
  const options = accountId ? (loaded?.accountId === accountId ? loaded.options : null) : [...DEFAULT_ALLERGY_OPTIONS]
  const editable = !readOnly && !disabled && (role === 'owner' || role === 'admin' || role === 'staff')
  const key = (item: RestaurantReservationAllergy) => JSON.stringify([item.kind, item.value])
  const choices = [...new Map([{kind:'option' as const,value:'なし'}, ...(options ?? []).map(value => ({ kind: 'option' as const, value })), ...values].map(item => [key(item), item])).values()]
  const change = (next: RestaurantReservationAllergy[]) => {
    const live = latest.current
    if (live.readOnly || live.disabled || !['owner','admin','staff'].includes(live.role ?? '')) return
    if (next.length > 32) { setRetryable(false); setError('選択できるアレルギーは32件までです。'); return }
    const addedNone = next.some(item => normalizeAllergen(item.value) === 'なし') && !live.values.some(item => normalizeAllergen(item.value) === 'なし')
    next = addedNone ? [{kind:'option',value:'なし'}] : next.filter(item => normalizeAllergen(item.value) !== 'なし' || next.length === 1)
    next = [...new Map(next.map(item => [key(item), item])).values()]
    if (JSON.stringify(next) === JSON.stringify(live.values)) return
    setError(''); setRetryable(false)
    latest.current = { ...live, values: next }
    live.onChange(next)
  }
  const create = async (query: string) => {
    const value = normalizeAllergen(query, options ?? [])
    if (!editable || !options || creating.current || !value) return
    if (value.length > 100 || values.length >= 32) { setRetryable(false); setError('候補は100文字以内、選択は32件以内にしてください。'); return }
    if (value === 'なし' || options.includes(value)) { change([...latest.current.values, {kind:'option',value}]); return }
    const admin = canAdministerRole(role) && Boolean(accountId)
    if (admin && (!accountId || !loaded)) return
    if (admin && options.length >= 32 && !options.includes(value)) { setRetryable(false); setError('共通の候補は32件までです。'); return }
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
      setLoaded({accountId:accountId!,options:result.data.options ?? next,version:result.data.version})
      change([...latest.current.values, {kind:'option',value}])
    } catch {
      if (epoch.current === ticket) { setError('候補を追加できませんでした。読み直してもう一度お試しください。'); setRetryable(true) }
    } finally {
      if (epoch.current === ticket) { creating.current = false; setSaving(false) }
    }
  }
  if (viewing) return <TextField aria-label="アレルギー" readOnly value={classifyAllergy(values).state === 'none' ? 'なし（確認済み）' : restaurantReservationAllergyLabels(values).join('、') || '未設定'} />
  const unlinkedAdmin = !accountId && canAdministerRole(role)
  return <>
    <MultiSelect aria-label="アレルギー" options={choices.map(item => ({ value:key(item),label:normalizeAllergen(item.value) === 'なし' ? 'なし（確認済み）' : restaurantReservationAllergyLabels([item])[0] }))}
      values={values.map(key)} onChange={keys => change(keys.flatMap(id => choices.filter(item => key(item) === id)))}
      disabled={!editable || !options || saving} loading={Boolean(accountId && !options && !error)} placeholder="アレルギーを選ぶ"
      onCreate={query => { void create(query) }} createLabel={query => canAdministerRole(role) && accountId ? `「${query}」を候補に追加` : `「その他：${query}」として追加`} maxChips={32} />
    {unlinkedAdmin ? <p className="text-caption text-ink-faint">LINE未連携の店舗では共通候補へ保存できないため、「その他」として記録します。</p> : null}
    {error ? <Notice tone="danger" density="compact" message={error} action={retryable ? <Button variant="text" size="inline" onClick={() => setRetry(n => n + 1)}>もう一度読み込む</Button> : undefined} /> : null}
  </>
}

/** 旧メモは一つの「その他」として残し、勝手に区切って食材にしない。 */
export function reservationAllergies(reservation: { allergies?: RestaurantReservationAllergy[] | null; allergy_note: string | null }): RestaurantReservationAllergy[] {
  return reservation.allergies ?? (reservation.allergy_note?.trim() ? [{ kind:'other', value:reservation.allergy_note.trim() }] : [])
}
