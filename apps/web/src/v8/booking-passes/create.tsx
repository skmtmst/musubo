'use client'

import { readSaveFieldErrors } from '@/lib/api/helpers/field-errors'
import { PASS_LIST_HREF, TARGET_KIND_LABEL, VALID_CHOICES_180 } from './words'

import { StepSection, StepContent } from '@/components/templates/steps'

import { Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useSearchParams } from 'next/navigation'
import { Plus } from 'lucide-react'
import type { BookingPassPlan, BookingPassPlanWrite } from '@line-crm/shared'
import { CreatePage } from '@/components/templates/create-page'
import Button from '@/components/shared/button'
import Toggle from '@/components/shared/toggle'
import ConfirmDialog from '@/components/shared/confirm-dialog'
import OperationTargetSummary from '@/components/shared/operation-target-summary'
import { EntityMultiPickerDialog } from '@/components/shared/entity-picker'
import { loadEntityCandidates } from '@/components/shared/entity-remote-field'
import { useEntityFolders } from '@/components/shared/entity-picker-data'
import type { EntityPickerItem } from '@/components/shared/entity-picker'
import { Field } from '@/components/shared/form-controls'
import ListState from '@/components/shared/list-state'
import Notice from '@/components/shared/notice'
import NumberField from '@/components/shared/number-field'
import EntitySelect from '@/components/shared/entity-select'
import SegmentedControl from '@/components/shared/segmented'
import Select from '@/components/shared/select'
import StatusBadge from '@/components/shared/status-badge'
import { TextField } from '@/components/shared/text-field'
import { notifySaved } from '@/components/shared/toast'
import { useListNavigationRouter as useRouter } from '@/components/shared/list-navigation'
import { usePageCrumbs, usePageTitle } from '@/components/shell/page-chrome'
import { useAccount } from '@/contexts/account-context'
import { ApiError } from '@/lib/api'
import { bookingPassPlansApi, type PassSalesDisclosure } from '@/lib/api/helpers/gap3'
import { restaurantTestApi, type RestaurantStore } from '@/lib/restaurant-test-api'
import { canManageRole, useStaffRole } from '@/lib/staff-role'
import { KIND_LABEL, VALID_CHOICES, failureText, periodLabel, countLabel, validLabel, yen } from './words'
import { SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import DisclosureDialog from './disclosure-dialog'
import styles from './passes.module.css'

/*
 * ★V8 回数券・月謝を作る・直す（B2-2 `nrtRJ`）。手順は 4 つ：① 種類と値段 ② 使える場所・予約 ③ 期限と利用ルール ④ LINE で売る。
 * 今の手順は開き、済んだ手順は 1 行に畳んで［変更する］で戻れる。［下書き保存］で下書き、［作る］で販売を始める。
 * 入口 `/booking/passes/new`（直すときは `?id=`。下書きだけ直せる）。
 */

type StepKey = 1 | 2 | 3 | 4
type TargetKind = 'booking' | 'store_checkout'
type Errors = { name?: string; price?: string; count?: string; storeId?: string; validDays?: string; lineSales?: string }

type Form = {
  kind: BookingPassPlan['kind']
  targetKind: TargetKind
  storeId: string
  lineSalesEnabled: boolean
  name: string
  price: string
  count: string
  monthlyLimit: string
  validDays: number
  menuIds: string[]
  allowWithoutPass: boolean
}

const EMPTY: Form = {
  kind: 'ticket',
  targetKind: 'booking',
  storeId: '',
  lineSalesEnabled: false,
  name: '',
  price: '',
  count: '10',
  monthlyLimit: '4',
  validDays: 180,
  menuIds: [],
  allowWithoutPass: true,
}

function fromPlan(plan: BookingPassPlan): Form {
  return {
    kind: plan.kind,
    targetKind: plan.targetKind === 'store_checkout' ? 'store_checkout' : 'booking',
    storeId: plan.storeId ?? '',
    lineSalesEnabled: Boolean(plan.lineSalesEnabled),
    name: plan.name,
    price: String(plan.price),
    count: String(plan.count ?? 10),
    monthlyLimit: String(plan.monthlyLimit ?? 4),
    validDays: plan.validDays,
    menuIds: plan.menuIds,
    allowWithoutPass: plan.allowWithoutPass,
  }
}

function isStoreFeatureAbsent(reason: unknown): boolean {
  return reason instanceof ApiError && (reason.status === 404 || (reason.status === 403 && reason.code === 'FEATURE_DISABLED'))
}

function PassCreateInner() {
  usePageTitle('回数券・月謝を作る')
  usePageCrumbs([{ label: '回数券・月謝', href: '/booking/menus?tab=passes' }])
  const router = useRouter()
  const params = useSearchParams()
  const editId = params.get('id')
  const { selectedAccountId: accountId, loading: accountLoading } = useAccount()
  const role = useStaffRole()
  const canEdit = canManageRole(role)
  const [form, setForm] = useState<Form>(EMPTY)
  const [original, setOriginal] = useState<BookingPassPlan | null>(null)
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error' | 'missing'>(editId ? 'loading' : 'ready')
  const [open, setOpen] = useState<StepKey>(1)
  const [errors, setErrors] = useState<Errors>({})
  const [busy, setBusy] = useState<'draft' | 'create' | null>(null)
  const [notice, setNotice] = useState('')
  const [menus, setMenus] = useState<EntityPickerItem[]>([])
  const [pickerOpen, setPickerOpen] = useState(false)
  const [stores, setStores] = useState<RestaurantStore[]>([])
  const [storesState, setStoresState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [storesRetry, setStoresRetry] = useState(0)
  const [disclosure, setDisclosure] = useState<PassSalesDisclosure | null>(null)
  const [disclosureState, setDisclosureState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [disclosureRetry, setDisclosureRetry] = useState(0)
  const [disclosureOpen, setDisclosureOpen] = useState(false)
  const [confirmCreate, setConfirmCreate] = useState(false)
  const [confirmScope, setConfirmScope] = useState('')
  const [validationBlocked, setValidationBlocked] = useState(false)
  useEffect(() => { setValidationBlocked(false) }, [form])
  const [dirty, setDirty] = useState(false)
  const errorsScope = useSaveFormErrors()
  const currentAttempt = useRef<{
    scope: string; key: string; plan: BookingPassPlan | null; signature: string
  } | null>(null)
  const scope = JSON.stringify([accountId, editId])
  if (!currentAttempt.current || currentAttempt.current.scope !== scope) {
    currentAttempt.current = { scope, key: crypto.randomUUID(), plan: null, signature: '' }
  }
  const attempt = currentAttempt.current
  const formKey = JSON.stringify(form)
  const formScope = useRef({ key: formKey })
  if (formScope.current.key !== formKey) formScope.current = { key: formKey }
  const authorityScope = useRef({ allowed: canEdit })
  if (authorityScope.current.allowed !== canEdit) authorityScope.current = { allowed: canEdit }
  const confirmTicket = useRef<{ attempt: typeof attempt; form: typeof formScope.current; authority: typeof authorityScope.current } | null>(null)
  const renderedTicket = confirmTicket.current
  const canEditRef = useRef(canEdit)
  canEditRef.current = canEdit
  const confirmChanged = confirmCreate && (!renderedTicket || renderedTicket.attempt !== attempt || renderedTicket.form !== formScope.current || renderedTicket.authority !== authorityScope.current)
  useEffect(() => {
    setConfirmCreate(false); setConfirmScope(''); setDisclosureOpen(false); setBusy(null); setNotice(''); setErrors({})
    setOriginal(null); setForm(EMPTY); setDirty(false)
    setLoadState(editId ? 'loading' : 'ready')
    errorsScope.reset()
  }, [attempt])

  const menuFolders = useEntityFolders('booking_menu', accountId)
  useEffect(() => { if (pickerOpen && accountId) menuFolders.load() }, [pickerOpen, accountId, menuFolders.load])

  const patch = (next: Partial<Form>) => {
    setErrors((current) => {
      const remaining = { ...current }
      for (const key of Object.keys(next)) {
        const errorKey = key === 'monthlyLimit' ? 'count' : key === 'lineSalesEnabled' ? 'lineSales' : key
        delete remaining[errorKey as keyof Errors]
      }
      return remaining
    })
    setNotice(''); setDirty(true); setForm((current) => ({ ...current, ...next })) }

  useEffect(() => {
    setMenus([])
    if (!accountId) return
    let alive = true
    loadEntityCandidates('booking_menu', accountId).then((items) => { if (alive) setMenus(items) }).catch(() => undefined)
    return () => { alive = false }
  }, [accountId])

  useEffect(() => {
    setStores([])
    if (!accountId) { setStoresState('ready'); return }
    if (typeof restaurantTestApi?.listStores !== 'function') { setStoresState('ready'); return }
    let alive = true
    setStoresState('loading')
    restaurantTestApi.listStores(accountId)
      .then((response) => {
        if (!alive) return
        const owned = (response.data?.stores ?? []).filter((store) => !store.line_account_id || store.line_account_id === accountId)
        setStores(owned)
        setStoresState('ready')
      })
      .catch((reason) => {
        if (!alive) return
        if (isStoreFeatureAbsent(reason)) { setStores([]); setStoresState('ready'); return }
        setStoresState('error')
      })
    return () => { alive = false }
  }, [accountId, storesRetry])

  useEffect(() => {
    setDisclosure(null)
    if (!accountId) { setDisclosureState('ready'); return }
    if (typeof bookingPassPlansApi.disclosure !== 'function') { setDisclosureState('ready'); return }
    let alive = true
    setDisclosureState('loading')
    bookingPassPlansApi.disclosure(accountId)
      .then((response) => {
        if (!alive) return
        if (!response.success) throw new Error('disclosure_failed')
        setDisclosure(response.data)
        setDisclosureState('ready')
      })
      .catch(() => { if (alive) setDisclosureState('error') })
    return () => { alive = false }
  }, [accountId, disclosureRetry])

  useEffect(() => {
    if (!editId || !accountId) return
    let alive = true
    bookingPassPlansApi.list(accountId, '', 0, 50)
      .then((response) => {
        if (!alive) return
        if (!response.success) throw new Error('failed')
        const found = response.data.items.find((plan) => plan.id === editId)
        if (!found || found.status !== 'draft') { setLoadState('missing'); return }
        setOriginal(found)
        setForm(fromPlan(found))
        setLoadState('ready')
      })
      .catch(() => { if (alive) setLoadState('error') })
    return () => { alive = false }
  }, [editId, accountId])

  const menuNameOf = useCallback((id: string) => menus.find((item) => item.id === id)?.name ?? id, [menus])
  const storeNameOf = useCallback((id: string) => stores.find((item) => item.id === id)?.name ?? '', [stores])
  const disclosureSaved = disclosureState === 'ready' && disclosure !== null && Boolean(disclosure.seller_name?.trim())
  const limited180 = form.kind === 'ticket' && (form.targetKind === 'store_checkout' || form.lineSalesEnabled)

  const lineSalesDisabledReason = form.kind !== 'ticket'
    ? '月謝には「LINEで売る」の印を付けられません。種類を回数券にしてください。'
    : disclosureState === 'loading'
      ? '特定商取引法に基づく表記の保存状態を確認しています。'
      : disclosureState === 'error'
        ? '特定商取引法に基づく表記を確認できませんでした。「表記を読み直す」を押してください。'
        : !disclosureSaved
          ? 'LINEで売るには、先に特定商取引法に基づく事業者の表記を保存してください。'
          : undefined

  const switchKind = (kind: BookingPassPlan['kind']) => {
    // 種類で欄が替わるので、替わる欄の直し方は消す。
    setErrors(({ name, price }) => ({ name, price }))
    if (kind === 'monthly') {
      patch({ kind, targetKind: 'booking', storeId: '', lineSalesEnabled: false })
      return
    }
    patch({ kind })
  }

  const switchTargetKind = (targetKind: TargetKind) => {
    if (targetKind === 'store_checkout') {
      const nextStoreId = form.storeId || (stores.length === 1 ? stores[0].id : '')
      patch({
        targetKind,
        storeId: nextStoreId,
        menuIds: [],
        allowWithoutPass: true,
        validDays: form.validDays > 180 ? 180 : form.validDays,
      })
      return
    }
    patch({ targetKind, storeId: '' })
  }

  const validationErrors = (): Errors => {
    const found: Errors = {}
    const price = Number(form.price)
    const count = Number(form.kind === 'ticket' ? form.count : form.monthlyLimit)
    if (!form.name.trim()) found.name = '名前を入れてください。'
    else if (form.name.trim().length > 100) found.name = '名前は 100 文字までです。'
    if (form.price.trim() === '' || !Number.isInteger(price) || price < 0) found.price = '0 以上の整数（円）を入れてください。'
    if (!Number.isInteger(count) || count < 1) found.count = form.kind === 'ticket' ? '1 以上の回数を入れてください。' : '1 か月に使える回数（1 以上）を入れてください。'
    if (form.kind === 'ticket' && form.targetKind === 'store_checkout' && !form.storeId.trim()) {
      found.storeId = '使える店舗を選んでください。'
    }
    if (limited180 && (!Number.isInteger(form.validDays) || form.validDays < 1 || form.validDays > 180)) {
      found.validDays = '店頭のお会計・LINEで売る回数券の期限は 180 日以内にしてください。'
    }
    if (form.kind === 'ticket' && form.lineSalesEnabled && !disclosureSaved) {
      found.lineSales = 'LINEで売るには、先に特定商取引法に基づく事業者の表記を保存してください。'
    }
    return found
  }
  const body = (): BookingPassPlanWrite | null => {
    const found = validationErrors()
    const price = Number(form.price)
    const count = Number(form.kind === 'ticket' ? form.count : form.monthlyLimit)
    setErrors(found)
    if (found.name || found.price || found.count) { setOpen(1); return null }
    if (found.storeId) { setOpen(2); return null }
    if (found.validDays) { setOpen(3); return null }
    if (found.lineSales) { setOpen(4); return null }
    const storeCheckout = form.kind === 'ticket' && form.targetKind === 'store_checkout'
    return {
      kind: form.kind,
      targetKind: storeCheckout ? 'store_checkout' : 'booking',
      storeId: storeCheckout ? form.storeId.trim() : null,
      lineSalesEnabled: form.kind === 'ticket' ? form.lineSalesEnabled : false,
      name: form.name.trim(),
      price,
      count: form.kind === 'ticket' ? count : null,
      monthlyLimit: form.kind === 'monthly' ? count : null,
      validDays: form.validDays,
      menuIds: storeCheckout ? [] : form.menuIds,
      allowWithoutPass: storeCheckout ? true : form.allowWithoutPass,
    }
  }

  const submit = async (start: boolean) => {
    if (!canEdit || busy || !accountId || (start && confirmScope !== scope)) return
    const payload = body()
    if (!payload) return
    const signature = JSON.stringify(payload)
    const stillHere = () => currentAttempt.current === attempt
    setBusy(start ? 'create' : 'draft')
    setNotice('')
    try {
      let plan = attempt.plan ?? original
      if (!plan || attempt.signature !== signature) {
        const response = plan
          ? await bookingPassPlansApi.save(accountId, plan.id, { ...payload, expectedVersion: plan.version })
          : await bookingPassPlansApi.create(accountId, payload, attempt.key)
        if (!response.success) throw new Error('回数券を保存できませんでした。')
        plan = response.data
        attempt.plan = plan
        attempt.signature = signature
      }
      if (start) {
        const started = await bookingPassPlansApi.start(accountId, plan.id, plan.version)
        if (!started.success) throw new Error('販売を始められませんでした。')
      }
      if (!stillHere()) return
      setDirty(false)
      setConfirmCreate(false)
      notifySaved(start ? `「${plan.name}」の販売を始めました。` : `「${plan.name}」を下書きで保存しました。`)
      router.push(PASS_LIST_HREF)
      return true
    } catch (reason) {
      if (!stillHere()) return
      errorsScope.capture(reason)
      const fieldErrors = readSaveFieldErrors(reason)
      if (Object.keys(fieldErrors).length > 0) {
        setErrors(current => ({
          ...current,
          name: fieldErrors.name ?? fieldErrors['form.name'],
          price: fieldErrors.price ?? fieldErrors['form.price'],
          count: fieldErrors.count ?? fieldErrors.monthlyLimit,
          storeId: fieldErrors.storeId,
          validDays: fieldErrors.validDays,
        }))
        setValidationBlocked(true)
        setNotice(`${Object.values(fieldErrors).join(' ')} 戻って入力を直してください。`)
      } else setNotice(failureText(reason, start ? '作る' : '保存する'))
      return false
    } finally {
      if (stillHere()) setBusy(null)
    }
  }

  const summary1 = [KIND_LABEL[form.kind], form.name.trim() || '名前はまだ', countLabel({ kind: form.kind, count: Number(form.count) || null, monthlyLimit: Number(form.monthlyLimit) || null }), form.price.trim() === '' ? '値段はまだ' : yen(Number(form.price) || 0)].join('・')
  const summary2 = form.targetKind === 'store_checkout'
    ? `${TARGET_KIND_LABEL.store_checkout}・${storeNameOf(form.storeId) || (form.storeId ? '選択済み' : '店舗はまだ')}`
    : form.menuIds.length === 0 ? 'すべての予約' : form.menuIds.map(menuNameOf).join('・')
  const summary3 = form.targetKind === 'store_checkout'
    ? `${periodLabel({ kind: form.kind, validDays: form.validDays })}（上限180日）・${storeNameOf(form.storeId) ? `${storeNameOf(form.storeId)}のみ有効` : '店頭のお会計で有効'}`
    : `${periodLabel({ kind: form.kind, validDays: form.validDays })}・${form.allowWithoutPass ? '券が無い人も予約できる' : '券が無い人は予約できない'}`
  const summary4 = form.lineSalesEnabled
    ? `LINEで売る印あり・事業者の表記 保存済み`
    : disclosureSaved
      ? 'LINEで売る印なし・事業者の表記 保存済み'
      : 'LINEで売る印なし・事業者の表記 未保存'

  const stepCard = (n: StepKey, title: string, summary: string, content: ReactNode) => (
    <StepSection readOnly={!canEdit} key={n} order={n} title={title} summary={summary} open={open === n} onChange={() => setOpen(n)}>{content}</StepSection>
  )

  const anyModalOpen = confirmCreate || disclosureOpen || pickerOpen
  const footer = canEdit ? (
    <>
      <Button onClick={() => router.push(PASS_LIST_HREF)} disabled={busy !== null}>キャンセル</Button>
      <Button variant="secondary" missingInput={{ reason: Object.values(validationErrors())[0] ?? null, onPress: () => { body() } }} onClick={() => void submit(false)} busy={busy === 'draft'} disabled={busy !== null}>下書き保存</Button>
      <Button
        missingInput={{ reason: Object.values(validationErrors())[0] ?? null, onPress: () => { body() } }}
        variant={anyModalOpen ? 'secondary' : 'primary'}
        onClick={() => {
          if (body()) {
            confirmTicket.current = { attempt, form: formScope.current, authority: authorityScope.current }
            setConfirmScope(scope)
            setConfirmCreate(true)
          }
        }}
        busy={busy === 'create'}
        disabled={busy !== null}
      >
        作る
      </Button>
    </>
  ) : null

  const validDayChoices = limited180
    ? Array.from(new Set([...VALID_CHOICES_180, ...(form.validDays <= 180 ? [form.validDays] : [])])).sort((a, b) => a - b)
    : Array.from(new Set([...VALID_CHOICES, form.validDays])).sort((a, b) => a - b)

  const content = accountLoading || loadState === 'loading' ? (
    <ListState kind="loading" title="読み込んでいます" />
  ) : !accountId ? (
    <ListState kind="empty" emptyPreset="readonly" title="LINEアカウントを選んでください" description="共通メニューで、回数券・月謝を作るアカウントを選んでください。" />
  ) : loadState === 'error' ? (
    <ListState kind="error" onRetry={() => window.location.reload()} />
  ) : loadState === 'missing' ? (
    <ListState kind="empty" emptyPreset="readonly" title="この回数券・月謝は直せません" description="見つからないか、販売を始めたあとです。販売を始めた券は、やめることだけできます。" />
  ) : (
    <StepContent step={open} className={styles.formSections}>
      {notice ? <Notice tone="danger" message={notice} /> : null}
      {stepCard(1, '種類と値段', summary1, (
        <>
          <Field label="種類" required>
            <SegmentedControl aria-label="種類" value={form.kind} onChange={switchKind} options={[{ value: 'ticket', label: '回数券' }, { value: 'monthly', label: '月謝' }]} />
          </Field>
          <Field label="名前" required error={errors.name}>
            <TextField aria-label="名前" value={form.name} maxLength={100} onChange={(event) => patch({ name: event.target.value })} />
          </Field>
          <div className={styles.row}>
            <Field label="値段" required error={errors.price}>
              <NumberField aria-label="値段" value={form.price} unit="円" min={0} onChange={(event) => patch({ price: event.target.value })} />
            </Field>
            {form.kind === 'ticket' ? (
              <Field label="回数" required error={errors.count}>
                <NumberField aria-label="回数" value={form.count} unit="回" min={1} onChange={(event) => patch({ count: event.target.value })} />
              </Field>
            ) : (
              <Field label="1 か月の回数" required error={errors.count}>
                <NumberField aria-label="1 か月の回数" value={form.monthlyLimit} unit="回" min={1} onChange={(event) => patch({ monthlyLimit: event.target.value })} />
              </Field>
            )}
          </div>
          <div><Button variant="secondary" onClick={() => setOpen(2)}>次へ</Button></div>
        </>
      ))}
      {stepCard(2, '使える場所・予約', summary2, (
        <>
          <Field label="対象" required note={form.kind === 'monthly' ? '店頭のお会計は回数券だけで選べます。' : undefined}>
            <SegmentedControl
              aria-label="対象"
              value={form.targetKind}
              onChange={switchTargetKind}
              options={[
                { value: 'booking', label: TARGET_KIND_LABEL.booking },
                { value: 'store_checkout', label: TARGET_KIND_LABEL.store_checkout, disabled: form.kind !== 'ticket' },
              ]}
            />
          </Field>
          {form.targetKind === 'store_checkout' ? (
            <>
              <p className={styles.note}>店舗用iPadで予約の詳細やお客さま検索から「1回使う」で消し込みます。予約メニューの選択は不要です。</p>
              <Field
                label="店舗"
                required
                error={errors.storeId}
                note={storesState === 'ready' && stores.length === 0 ? '飲食店の店舗があるアカウントで選べます。' : 'この回数券を使える店舗を1つ選びます。'}
              >
                <EntitySelect
                  aria-label="店舗"
                  noun="店舗"
                  size="full"
                  placeholder="店舗を選ぶ"
                  value={form.storeId}
                  disabled={storesState === 'ready' && stores.length === 0}
                  candidatesStatus={storesState}
                  onRetryCandidates={() => setStoresRetry((n) => n + 1)}
                  options={stores.map((store) => ({ value: store.id, label: store.name }))}
                  onChange={(storeId) => patch({ storeId })}
                />
              </Field>
            </>
          ) : (
            <>
              <p className={styles.note}>この券で予約できるメニュー・クラスを選びます。選ばないと、すべての予約で使えます。</p>
              <div className={styles.picked}>
                {form.menuIds.map((id) => (
                  <Button key={id} variant="secondary" onClick={() => patch({ menuIds: form.menuIds.filter((value) => value !== id) })} title="押すと外します">{`${menuNameOf(id)} ×`}</Button>
                ))}
                <Button variant="secondary" icon={<Plus size={16} aria-hidden="true" />} onClick={() => setPickerOpen(true)}>選択する</Button>
              </div>
            </>
          )}
          <div><Button variant="secondary" onClick={() => setOpen(3)}>次へ</Button></div>
        </>
      ))}
      {stepCard(3, '期限と利用ルール', summary3, (
        <>
          {form.kind === 'ticket' ? (
            <Field
              label="期限"
              error={errors.validDays}
              note={limited180 ? '買った日から数えます（上限180日・6か月）。' : '買った日から数えます（店頭・LINE販売は上限180日）。'}
            >
              <Select
                aria-label="期限"
                value={String(form.validDays)}
                onChange={(value) => patch({ validDays: Number(value) })}
                options={validDayChoices.map((days) => ({ value: String(days), label: `買って ${validLabel(days)}` }))}
              />
            </Field>
          ) : (
            <Field label="期限" note="月謝は、毎月その月の回数を使えます。">
              <Select aria-label="期限" value={String(form.validDays)} onChange={(value) => patch({ validDays: Number(value) })} options={Array.from(new Set([...VALID_CHOICES, form.validDays])).sort((a, b) => a - b).map((days) => ({ value: String(days), label: `つづけられる期間：${validLabel(days)}` }))} />
            </Field>
          )}
          {form.targetKind === 'store_checkout' ? (
            <p className={styles.note}>店頭のお会計で使う回数券は、席の予約に必須の券にはなりません。予約なしで来店したお客さまにも店舗用iPadで使えます。</p>
          ) : (
            <Field label="券が無い人の予約">
              <span className={styles.picked}>
                <Toggle checked={form.allowWithoutPass} label="券が無い人も予約できる" onChange={(checked) => patch({ allowWithoutPass: checked })} />
                <span className="text-body">券が無い人も予約できる</span>
              </span>
            </Field>
          )}
          <div><Button variant="secondary" onClick={() => setOpen(4)}>次へ</Button></div>
        </>
      ))}
      {stepCard(4, 'LINE で売る', summary4, (
        <>
          <Notice
            tone="info"
            message="お支払いの接続前のため、今はまだお客さまがLINEの画面から購入することはできません。特定商取引法に基づく表記と「LINEで売る」の印をあらかじめ登録しておけます。"
          />
          <Field label="特定商取引法に基づく表記" optional>
            <div className={styles.disclosureRow}>
              <StatusBadge tone={disclosureSaved ? 'success' : 'neutral'}>
                {disclosureSaved
                  ? `保存済み（${disclosure!.seller_name}）`
                  : disclosureState === 'loading'
                    ? '確認中'
                    : disclosureState === 'error'
                      ? '読み込み失敗'
                      : '未保存'}
              </StatusBadge>
              <div className={styles.picked}>
                {disclosureState === 'error' ? (
                  <Button variant="secondary" onClick={() => setDisclosureRetry((n) => n + 1)}>表記を読み直す</Button>
                ) : null}
                {canEdit ? (
                  <Button variant="secondary" disabled={disclosureState === 'loading'} onClick={() => setDisclosureOpen(true)}>
                    {disclosureSaved ? '表記を確認・編集する' : '事業者の表記を登録する'}
                  </Button>
                ) : null}
              </div>
            </div>
          </Field>
          <Field label="LINE で売る印" optional error={errors.lineSales}>
            <span className={styles.picked}>
              <Toggle
                checked={form.lineSalesEnabled}
                disabled={!canEdit || Boolean(lineSalesDisabledReason)}
                disabledReason={lineSalesDisabledReason}
                label="LINE で売る印を付ける"
                onChange={(checked) => patch({
                  lineSalesEnabled: checked,
                  ...(checked && form.validDays > 180 ? { validDays: 180 } : {}),
                })}
              />
              <span className="text-body">LINE で売る対象にする（LINEからの購入は未公開）</span>
            </span>
            {lineSalesDisabledReason ? (
              <p className={styles.reasonNote} role="status">{lineSalesDisabledReason}</p>
            ) : null}
          </Field>
        </>
      ))}
    </StepContent>
  )

  return (
    <SaveErrorScope errors={errorsScope}>
      <CreatePage
        boardId="nrtRJ"
        title="回数券・月謝を作る"
        help="お客さまが予約や店頭のお会計で使う回数券・月謝の種類を作ります。下書きで保存して、あとから販売を始められます。"
        readOnly={!canEdit}
        dirty={dirty}
        busy={busy !== null}
        footerActions={footer}
      >
        {content}
      </CreatePage>
      {pickerOpen ? (
        <EntityMultiPickerDialog
          title="使える予約"
          description="この券で予約できるメニュー・クラスを選びます。"
          items={menus} folders={menuFolders.folders} foldersFailed={menuFolders.failed}
          initialIds={form.menuIds}
          unit="件"
          onCancel={() => setPickerOpen(false)}
          onConfirm={(ids) => { patch({ menuIds: ids }); setPickerOpen(false) }}
        />
      ) : null}
      {accountId ? (
        <DisclosureDialog
          open={disclosureOpen}
          accountId={accountId}
          initial={disclosure}
          onSaved={(saved) => { setDisclosure(saved); setDisclosureState('ready') }}
          onReloaded={(latest) => { setDisclosure(latest); setDisclosureState('ready') }}
          onClose={() => setDisclosureOpen(false)}
        />
      ) : null}
      <ConfirmDialog
        open={confirmCreate && confirmScope === scope}
        title={`「${form.name.trim()}」の販売を始めますか？`}
        description="始めると、種類・回数・値段・使える場所や予約は変えられません。お客さまに券を付けられるようになります。まだ始めないときは、下書き保存を押してください。"
        confirmLabel="販売を始める"
        busy={busy === 'create'}
        cancelLabel={validationBlocked ? "戻って直す" : "キャンセル"} confirmDisabled={validationBlocked || confirmChanged} confirmDisabledReason={confirmChanged ? '内容が変わりました。閉じて確認し直してください。' : '戻って入力を直してください。'}
        error={notice || undefined} onSuccess={() => { confirmTicket.current = null; setConfirmCreate(false) }} onConfirm={() => { if (renderedTicket && renderedTicket === confirmTicket.current && renderedTicket.attempt === currentAttempt.current && renderedTicket.form === formScope.current && renderedTicket.authority === authorityScope.current && canEditRef.current) return submit(true) }}
        onCancel={() => { confirmTicket.current = null; setConfirmCreate(false) }}
      ><OperationTargetSummary accounts={[{ id: accountId ?? '' }]} /></ConfirmDialog>
    </SaveErrorScope>
  )
}

export default function PassCreateV8() {
  return <Suspense fallback={<ListState kind="loading" title="読み込んでいます" />}><PassCreateInner /></Suspense>
}
