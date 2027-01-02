'use client'

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { allergenOverlap, allergyTextLength, ALLERGY_TEXT_MAX, classifyAllergy, normalizeAllergen, DEFAULT_ALLERGY_OPTIONS, restaurantReservationAllergyLabels, type RestaurantReservationAllergy } from '@line-crm/shared'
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

function isDismissTarget(element: Element | null): boolean {
  if (!element) return false
  const button = element.closest('button, [role="button"]')
  if (!button) return false
  if (
    button.hasAttribute('data-close-control')
    || button.getAttribute('data-dialog-action') === 'secondary'
    || button.getAttribute('data-dialog-action') === 'danger'
    || button.getAttribute('data-variant') === 'danger'
    || button.getAttribute('data-variant') === 'danger-outline'
  ) return true
  const text = button.textContent?.trim()
  return text === 'キャンセル' || text === '閉じる'
}

/** 予約の構造化値を保ち、友だち情報と同じアカウントの候補を選ぶ。 */
export default function ReservationAllergySelect(props: Props) {
  return <Field label="アレルギー"><SaveErrorField names={['allergies']}><AllergyControl {...props} /></SaveErrorField></Field>
}

function AllergyControl({ accountId, role, values, onChange, readOnly = false, disabled = false }: Props) {
  const canReadOptions = role === 'owner' || role === 'admin' || role === 'staff'
  const viewing = readOnly || !canReadOptions
  const [loaded, setLoaded] = useState<{ accountId: string; options: string[]; version: number } | null>(null)
  const [query, setQuery] = useState('')
  const hintRef = useRef<HTMLParagraphElement>(null)
  const [hintHeight, setHintHeight] = useState(0)
  const [filterPicked, setFilterPicked] = useState(false)
  const [error, setError] = useState('')
  const [retryable, setRetryable] = useState(false)
  const [retry, setRetry] = useState(0)
  const [saving, setSaving] = useState(false)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const queryRef = useRef('')
  const filterPickedRef = useRef(false)
  const loadedRef = useRef(loaded)
  loadedRef.current = loaded
  const epoch = useRef(0)
  const creating = useRef(false)
  const latest = useRef({ accountId, role, values, onChange, readOnly, disabled })
  latest.current = { accountId, role, values, onChange, readOnly, disabled }
  useEffect(() => {
    const ticket = ++epoch.current
    setLoaded(null); setError(''); setRetryable(false); setSaving(false); creating.current = false
    queryRef.current = ''; filterPickedRef.current = false; setFilterPicked(false); setQuery('')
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
  const change = (next: RestaurantReservationAllergy[], keepHintForSave = false) => {
    const live = latest.current
    if (live.readOnly || live.disabled || !['owner','admin','staff'].includes(live.role ?? '')) return
    if (next.length > 32) { setRetryable(false); setError('選択できるアレルギーは32件までです。'); return }
    const addedNone = next.some(item => normalizeAllergen(item.value) === 'なし') && !live.values.some(item => normalizeAllergen(item.value) === 'なし')
    next = addedNone ? [{kind:'option',value:'なし'}] : next.filter(item => normalizeAllergen(item.value) !== 'なし' || next.length === 1)
    next = [...new Map(next.map(item => [key(item), item])).values()]
    if (JSON.stringify(next) === JSON.stringify(live.values)) return
    if (next.length > live.values.length && !keepHintForSave) setHintHeight(0)
    setError(''); setRetryable(false)
    latest.current = { ...live, values: next }
    live.onChange(next)
  }
  const commitPendingQuery = (): 'none' | 'committed' | 'invalid' => {
    const raw = queryRef.current
    if (!raw.trim() || filterPickedRef.current) return 'none'
    const live = latest.current
    const currentOptions = live.accountId ? (loadedRef.current?.accountId === live.accountId ? loadedRef.current.options : null) : [...DEFAULT_ALLERGY_OPTIONS]
    const canEdit = !live.readOnly && !live.disabled && (live.role === 'owner' || live.role === 'admin' || live.role === 'staff')
    if (!canEdit || !currentOptions || creating.current) return 'none'
    const value = normalizeAllergen(raw, currentOptions)
    if (!value) {
      queryRef.current = ''; filterPickedRef.current = false; setFilterPicked(false); setQuery('')
      return 'none'
    }
    const alreadySelected = live.values.some(item => {
      const normalizedItem = normalizeAllergen(item.value, currentOptions)
      return normalizedItem === value || (value !== 'なし' && normalizedItem !== 'なし' && allergenOverlap([normalizedItem], [value]).length > 0)
    })
    if (alreadySelected) {
      queryRef.current = ''; filterPickedRef.current = false; setFilterPicked(false); setQuery('')
      return 'committed'
    }
    const nextCount = value === 'なし' ? 1 : live.values.filter(item => normalizeAllergen(item.value) !== 'なし').length + 1
    if (allergyTextLength(value) > ALLERGY_TEXT_MAX || nextCount > 32) {
      setRetryable(false)
      setError(`候補は${ALLERGY_TEXT_MAX}文字以内、選択は32件以内にしてください。`)
      return 'invalid'
    }
    const item: RestaurantReservationAllergy = value === 'なし' || currentOptions.includes(value)
      ? { kind: 'option', value }
      : { kind: 'other', value }
    queryRef.current = ''; filterPickedRef.current = false; setFilterPicked(false); setQuery('')
    change([...live.values, item], true)
    return 'committed'
  }
  const commitRef = useRef(commitPendingQuery)
  commitRef.current = commitPendingQuery
  useEffect(() => {
    if (viewing) return
    const onSubmitCapture = (event: Event) => {
      if (!queryRef.current.trim() || filterPickedRef.current) return
      const anchor = rootRef.current
      if (!anchor || !(event.target instanceof HTMLFormElement) || !event.target.contains(anchor)) return
      const status = flushSync(() => commitRef.current())
      if (status === 'invalid') {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    const onClickCapture = (event: MouseEvent) => {
      if (!queryRef.current.trim() || filterPickedRef.current) return
      const anchor = rootRef.current
      const rawTarget = event.target instanceof Element ? event.target : null
      const button = rawTarget?.closest('button, [role="button"]') ?? null
      if (!anchor || !button || anchor.contains(button) || button.closest('[role="listbox"]') || isDismissTarget(button)) return
      const scope = anchor.closest('[role="dialog"]') ?? anchor.closest('form') ?? anchor.closest('[data-page-template]') ?? document.body
      if (!scope.contains(button)) return
      const isPrimarySubmit = (button instanceof HTMLButtonElement && button.type === 'submit')
        || button.getAttribute('data-dialog-action') === 'primary'
        || button.getAttribute('data-variant') === 'primary'
      if (!isPrimarySubmit) return
      const status = flushSync(() => commitRef.current())
      if (status === 'invalid') {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    window.addEventListener('submit', onSubmitCapture, true)
    window.addEventListener('click', onClickCapture, true)
    return () => {
      window.removeEventListener('submit', onSubmitCapture, true)
      window.removeEventListener('click', onClickCapture, true)
    }
  }, [viewing])
  const create = async (rawQuery: string) => {
    const value = normalizeAllergen(rawQuery, options ?? [])
    if (!editable || !options || creating.current || !value) return
    if (allergyTextLength(value) > ALLERGY_TEXT_MAX || values.length >= 32) { setRetryable(false); setError(`候補は${ALLERGY_TEXT_MAX}文字以内、選択は32件以内にしてください。`); return }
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
  const readOnlyField = <TextField aria-label="アレルギー" readOnly value={classifyAllergy(values).state === 'none' ? 'アレルギーなし（確認済み）' : restaurantReservationAllergyLabels(values).join('、') || '未設定'} />
  const unlinkedAdmin = !accountId && canAdministerRole(role)
  const trimmedQuery = query.trim()
  const pendingNormalized = editable && options && !saving && !filterPicked && trimmedQuery ? normalizeAllergen(trimmedQuery, options) : ''
  const pendingAlreadySelected = Boolean(pendingNormalized && options && values.some(item => {
    const normalizedItem = normalizeAllergen(item.value, options)
    return normalizedItem === pendingNormalized || (pendingNormalized !== 'なし' && normalizedItem !== 'なし' && allergenOverlap([normalizedItem], [pendingNormalized]).length > 0)
  }))
  const pendingSavedLabel = !pendingNormalized || pendingAlreadySelected || pendingNormalized.length > 100
    ? null
    : pendingNormalized === 'なし'
      ? 'アレルギーなし（確認済み）'
      : options?.includes(pendingNormalized)
        ? pendingNormalized
        : `その他：${pendingNormalized}`
  useLayoutEffect(() => {
    if (pendingSavedLabel && hintRef.current) setHintHeight(hintRef.current.getBoundingClientRect().height)
  }, [pendingSavedLabel, trimmedQuery])
  if (viewing) return readOnlyField
  return <>
    <MultiSelect rootElementRef={rootRef} aria-label="アレルギー" options={choices.map(item => ({ value:key(item),label:normalizeAllergen(item.value) === 'なし' ? 'アレルギーなし（確認済み）' : restaurantReservationAllergyLabels([item])[0] }))}
      values={values.map(key)} query={query} onQueryChange={next => { queryRef.current = next; filterPickedRef.current = false; setFilterPicked(false); setQuery(next); if (next.trim()) { setError(''); setRetryable(false) } }}
      onChange={keys => {
        if (keys.length > values.length && queryRef.current.trim() !== '') {
          filterPickedRef.current = true
          setFilterPicked(true)
        }
        change(keys.flatMap(id => choices.filter(item => key(item) === id)))
      }}
      onBlurOutside={(event, { matchesCount }) => {
        if (isDismissTarget(event.relatedTarget instanceof Element ? event.relatedTarget : null)) return
        const normalized = options ? normalizeAllergen(queryRef.current, options) : ''
        if (matchesCount === 0 || normalized === 'なし' || (options && options.includes(normalized))) {
          commitPendingQuery()
        }
      }}
      disabled={!editable || !options || saving} loading={Boolean(accountId && !options && !error)} placeholder="アレルギーを選ぶ"
      onCreate={rawQuery => { void create(rawQuery) }} createLabel={rawQuery => canAdministerRole(role) && accountId ? `「${rawQuery}」を候補に追加` : `「その他：${rawQuery}」として追加`} maxChips={32} />
    {hintHeight > 0 || pendingSavedLabel ? <p ref={hintRef} className="text-caption text-ink-faint" style={{ minBlockSize: hintHeight || undefined }}>{pendingSavedLabel ? `「${trimmedQuery}」はまだ追加していません。保存すると「${pendingSavedLabel}」として残ります` : null}</p> : null}
    {unlinkedAdmin ? <p className="text-caption text-ink-faint">LINE未連携の店舗では共通候補へ保存できないため、「その他」として記録します。</p> : null}
    {error ? <Notice tone="danger" density="compact" message={error} action={retryable ? <Button variant="text" size="inline" onClick={() => setRetry(n => n + 1)}>もう一度読み込む</Button> : undefined} /> : null}
  </>
}

/** 旧メモは一つの「その他」として残し、勝手に区切って食材にしない。 */
export function reservationAllergies(reservation: { allergies?: RestaurantReservationAllergy[] | null; allergy_note: string | null }): RestaurantReservationAllergy[] {
  return reservation.allergies ?? (reservation.allergy_note?.trim() ? [{ kind:'other', value:reservation.allergy_note.trim() }] : [])
}
