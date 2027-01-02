'use client'
import { useLineDeliveryOn } from '@/lib/use-line-delivery-on'
import { MENU_CATEGORIES } from '@line-crm/shared'
import MenuDeliveryCard from './delivery-card'
import { usePermissionLockReason } from '@/components/shared/use-permission-lock-reason'
import PageLoadFrame from '@/components/templates/page-load-frame'


import { guideDraftKey, readGuideDraft, writeGuideDraft } from '@/lib/scoped-guide-draft'
import { missingInputsReason } from '@/lib/required-input-reason'
import { useFormErrors } from '@/lib/use-form-errors'
import { storedStringList } from '@/lib/stored-json'

import { Suspense, useCallback, useEffect, useState } from 'react'
import { useRef } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { Check } from 'lucide-react'
import { CreatePage } from '@/components/templates/create-page'
import { CreateSummaryCard } from '@/components/templates/create-parts'
import { usePageCrumbs, usePageTitle } from '@/components/shell/page-chrome'
import PageResourceScope, { usePageResourceTask } from '@/components/shell/page-resource-scope'
import { resolveResourceTitle } from '@/lib/resource-title'
import Button from '@/components/shared/button'
import Card, { CardHeader } from '@/components/shared/card'
import ConfirmDialog from '@/components/shared/confirm-dialog'
import OperationTargetSummary from '@/components/shared/operation-target-summary'
import { japaneseDetailOf } from '@/components/shared/api-error-message'
import DateTimeField from '@/components/shared/date-time-field'
import HelpTip from '@/components/shared/help-tip'
import ListState from '@/components/shared/list-state'
import Notice from '@/components/shared/notice'
import NumberInput from '@/components/shared/number-field'
import Select from '@/components/shared/select'
import TargetMissing from '@/components/shared/target-missing'
import { Field, TextArea } from '@/components/shared/form-controls'
import RegisteredImageSelect from '@/components/shared/registered-image-select'
import MediaSlot from '@/components/shared/media-slot'
import { uploadToMediaLibrary } from '@/components/shared/media-library-upload'
import AllergyField from '@/components/shared/allergy-field'
import { allergyValues, parseRestaurantCoursePhotos, readRestaurantCoursePhotos, type RestaurantCoursePhoto } from '@line-crm/shared'
import CoursePhotos from './course-photos'
import CustomerSample, { type CustomerSampleValue } from './customer-sample'
import { COURSE_DURATION_BOOKING_REASON, courseDurationLabel } from './course-duration'
import { SettingsFormRow } from '@/components/shared/settings-form-card'
import { TextField } from '@/components/shared/text-field'
import { SaveErrorField, SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import { notifySaved } from '@/components/shared/toast'
import { emptyValue } from '@/components/shared/empty-value'
import { useAccount } from '@/contexts/account-context'
import { api, ApiError, fetchApi } from '@/lib/api'
import { formatDateTime as polishFormatDateTime, formatYen } from '@/lib/format'
import { formatDurationMinutes } from '@/lib/format-duration'
import { datetimeLocalJstToUtcIso } from '@/lib/jst-datetime'
import { canAdministerRole, useStaffRole } from '@/lib/staff-role'
import { canEditFeature } from '@/lib/staff-capability'
import { restaurantTestApi, type RestaurantMenuItem } from '@/lib/restaurant-test-api'
import { MenuPaymentFields, PaymentConflictError, useMenuPayment } from '@/v8/booking-payments/public/menu-payment/index'
import { emitGuideSignal, guideProcedureTotal } from '@/v8/onboarding/public/guide-overlay/index'
import { useSharedGuide } from '@/v8/onboarding/public/guide-shared/index'
import styles from './edit.module.css'

/*
 * ★V8 メニュー管理 › コース・単品の編集（修正案 f4bLF の mauOC）。1枚の編集ページ＋右にお客さまのスマホの見本。
 * 前の「追加・変更の窓」は消し、一覧の［変更］［メニューを追加する］はここへ来る。
 * 受け付ける指定：?id=<品目>（変更）・?store=<店舗>（追加）。
 * 送る形は前の窓と同じ（createMenu／updateMenu。価格変更は確認後に確定）。お支払いはコースだけ。
 * 「受ける人数」は今のデータに無いので置かない（口待ち）。所要時間を保存する。
 */

type Period = 'lunch' | 'dinner' | 'both'
type Draft = { category: string; duration: string; kind: 'course' | 'a_la_carte'; name: string; price: string; period: Period; effectiveAt: string; allergens: string[]; description: string; imageMediaId: string | null; photos: RestaurantCoursePhoto[]; status: 'draft' | 'active' }
const LIST_HREF = '/restaurant-test/menu'
const DESCRIPTION_EXAMPLE = '例：前菜・お造り・焼き物・デザートなど全8品。2名さまから承ります。'

/** お支払いの「？」。つないでいない店で何が出るかと、お客さまの進み方をまとめて伝える。 */
function PaymentHelp({ saved }: { saved: boolean }) {
  return <HelpTip label="お支払いの説明" block>
    <p className="text-caption">先払いのときは、予約の 5 段目に「お支払い」が出て、Stripe の支払いページへ進みます。払い終わると予約が決まります。払われないと仮の予約は取り消します。</p>
    <p className="text-caption">{saved
      ? 'お支払いをつないでいないときは、この欄に「お支払いをつなぐ」の案内が出ます。つなぐと、コースごとに先払いを選べます。'
      : '保存すると、このページにお支払いの欄が出ます。つないでいないときは、その欄の「お支払いをつなぐ」からつなぐと、コースごとに先払いを選べます。'}</p>
  </HelpTip>
}
const COURSE_DURATION_MINUTES = Array.from({ length: 12 }, (_, index) => (index + 1) * 30)

function durationOption(minutes: number) {
  return { value: String(minutes), label: `${formatDurationMinutes(minutes)}${minutes >= 60 ? `（${minutes}分）` : ''}` }
}

const COURSE_DURATION_OPTIONS = COURSE_DURATION_MINUTES.map(durationOption)

function periodLabel(periods: string[]): string {
  return periods.map((period) => (period === 'lunch' ? 'ランチ' : 'ディナー')).join('・') || emptyValue('unknown')
}
function draftOf(item: RestaurantMenuItem | null): Draft {
  if (!item) return { category: '', duration: '', kind: 'course', name: '', price: '', period: 'both', effectiveAt: '', allergens: [], description: '', imageMediaId: null, photos: [], status: 'draft' }
  const periods = storedStringList(item.service_periods_json)
  return {
    category: item.category ?? '', duration: item.duration_minutes == null ? '' : String(item.duration_minutes), kind: item.kind, name: item.name, price: String(item.price),
    period: periods.length > 1 ? 'both' : periods[0] === 'lunch' || periods[0] === 'dinner' ? periods[0] : 'both',
    effectiveAt: '', allergens: storedStringList(item.allergens_json), description: item.description ?? '', imageMediaId: item.image_media_id ?? null, photos: readRestaurantCoursePhotos(item.photo_gallery_json, item.image_media_id), status: item.status === 'draft' ? 'draft' : 'active',
  }
}

function restoreCourseDraft(key: string | null, baseline: Draft): Draft {
  const saved = readGuideDraft<{ baseline: string; input: Draft }>(key)
  if (!saved?.input || saved.baseline !== JSON.stringify(baseline)) return baseline
  const input = saved.input
  const text = (field: keyof Draft, limit = 2000) => typeof input[field] === 'string' ? input[field].slice(0, limit) : baseline[field] as string
  const photos = parseRestaurantCoursePhotos(input.photos) ?? []
  return {
    ...baseline,
    name: text('name'), category: text('category', 20), price: text('price', 15), duration: text('duration', 10), description: text('description'),
    allergens: Array.isArray(input.allergens) ? allergyValues(JSON.stringify(input.allergens)) : baseline.allergens, effectiveAt: text('effectiveAt', 25),
    kind: input.kind === 'a_la_carte' ? input.kind : 'course',
    period: input.period === 'lunch' || input.period === 'dinner' ? input.period : 'both',
    status: input.status === 'active' ? 'active' : 'draft',
    photos, imageMediaId: photos[0]?.mediaId ?? (typeof input.imageMediaId === 'string' ? input.imageMediaId : null),
  }
}

function MenuEditBody() {
  const captureResource = usePageResourceTask()
  const params = useSearchParams()
  const id = params.get('id')
  const storeParam = params.get('store')
  const router = useRouter()
  const saveErrors = useSaveFormErrors()
  const { selectedAccountId } = useAccount()
  const contextKey = JSON.stringify([selectedAccountId, id, storeParam])
  const currentContext = useRef(contextKey)
  currentContext.current = contextKey
  const loadSequence = useRef(0)
  const role = useStaffRole()
  const canEdit = canEditFeature('/restaurant-test/menu', role)
  const editLock = usePermissionLockReason(canEdit)
  /* お支払いの方法は、メニューを変えられる人の中でもオーナーと管理者だけが決める。 */
  const canSetPayment = canAdministerRole(role)
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [item, setItem] = useState<RestaurantMenuItem | null>(null)
  const [storeId, setStoreId] = useState<string | null>(null)
  const [storeIdentity, setStoreIdentity] = useState<{ accountId: string; id: string; name: string | null } | null>(null)
  const [storeAccountId, setStoreAccountId] = useState<string | null>(null)
  const [mediaName, setMediaName] = useState<string | null>(null)
  const [imageError, setImageError] = useState<string | null>(null)
  const [draft, setDraft] = useState<Draft>(draftOf(null))
  const [saved, setSaved] = useState<Draft>(draftOf(null))
  const [courseSaved, setCourseSaved] = useState(false)
  const [publishedAfterPartialSave, setPublishedAfterPartialSave] = useState(false)
  const [busy, setBusy] = useState(false)
  const [imageUploading, setImageUploading] = useState(false)
  const uploadPermission = useRef({ canEdit, contextKey, storeAccountId })
  if (uploadPermission.current.canEdit !== canEdit || uploadPermission.current.contextKey !== contextKey || uploadPermission.current.storeAccountId !== storeAccountId) uploadPermission.current = { canEdit, contextKey, storeAccountId }
  const [error, setError] = useState<string | null>(null)
  const [menuConflict, setMenuConflict] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [confirmingPrice, setConfirmingPrice] = useState(false)
  const [confirmingPublish, setConfirmingPublish] = useState(false)

  const load = useCallback(async () => {
    if (!selectedAccountId) return
    const sequence = ++loadSequence.current
    setState('loading')
    try {
      const [response, storeContext] = await Promise.all([
        restaurantTestApi.snapshot(selectedAccountId),
        id || storeParam ? null : restaurantTestApi.storeContext(selectedAccountId),
      ])
      if (sequence !== loadSequence.current || currentContext.current !== contextKey) return
      const found = id ? response.data.menuItems.find((row) => row.id === id) ?? null : null
      setItem(found)
      const activeStores = response.data.stores.filter(store => store.status === 'active')
      const ownedStores = activeStores.filter(store => store.line_account_id === selectedAccountId)
      const availableStores = ownedStores.length ? ownedStores : activeStores
      const selectedStoreId = storeContext?.data.selectedStore?.id
      const selectedStore = availableStores.find(store => store.id === selectedStoreId)
      const fallbackStore = !selectedStoreId && availableStores.length === 1 ? availableStores[0] : null
      const nextStoreId = found?.store_id ?? storeParam ?? selectedStore?.id ?? fallbackStore?.id ?? null
      setStoreId(nextStoreId)
      setStoreIdentity(nextStoreId ? { accountId: selectedAccountId, id: nextStoreId, name: response.data.stores.find(store => store.id === nextStoreId)?.name ?? null } : null)
      setStoreAccountId(response.data.stores.find(store => store.id === nextStoreId)?.line_account_id ?? null)
      setDraft(draftOf(found)); setSaved(draftOf(found))
      setMenuConflict(false); setError(null)
      setState('ready')
    } catch {
      if (sequence === loadSequence.current && currentContext.current === contextKey) setState('error')
    }
  }, [selectedAccountId, id, storeParam, contextKey])
  useEffect(() => { void load(); return () => { loadSequence.current++ } }, [load])

  useEffect(() => {
    let active = true
    setMediaName(null)
    if (draft.imageMediaId && storeAccountId) void api.media.detail(draft.imageMediaId, storeAccountId)
      .then(result => { if (active) setMediaName(result.success ? result.data.item.filename : '画像名を確認できませんでした') })
      .catch(() => { if (active) setMediaName('画像名を確認できませんでした') })
    return () => { active = false }
  }, [draft.imageMediaId, storeAccountId])

  const editing = item
  const course = draft.kind === 'course'
  const deliveryOn = useLineDeliveryOn(storeAccountId, true)
  const guide = useSharedGuide()?.guide
  const guideCourseKey = canEdit && storeIdentity?.accountId === selectedAccountId
    && guide?.stepKey === 'friendAdd' && (guide.phase === 'active' || guide.phase === 'paused')
    ? guideDraftKey(`course:${id ?? 'new'}`, selectedAccountId, storeIdentity?.id)
    : null
  const [draftRestoredKey, setDraftRestoredKey] = useState<string | null>(null)
  useEffect(() => {
    if (!guideCourseKey || state !== 'ready' || draftRestoredKey === guideCourseKey) return
    const restored = restoreCourseDraft(guideCourseKey, saved)
    if (restored !== saved) setDraft(restored)
    setDraftRestoredKey(guideCourseKey)
  }, [guideCourseKey, state, draftRestoredKey, saved])
  useEffect(() => {
    if (state !== 'ready' || !guideCourseKey || draftRestoredKey !== guideCourseKey) return
    writeGuideDraft(guideCourseKey, JSON.stringify(draft) === JSON.stringify(saved) ? null : { baseline: JSON.stringify(saved), input: draft })
  }, [state, guideCourseKey, draftRestoredKey, draft, saved])
  const awaitingGuide = course && guide?.phase === 'active' && guide.stepKey === 'friendAdd'
  const guideCanSave = !awaitingGuide || guide.procedureIndex >= guideProcedureTotal(guide.stepKey)
  const payment = useMenuPayment('course', selectedAccountId, editing && editing.kind === 'course' ? editing.id : null)
  const priceChanged = Boolean(editing && draft.price !== '' && Number(draft.price) !== editing.price)
  const priceStartsAt = draft.effectiveAt ? new Date(datetimeLocalJstToUtcIso(draft.effectiveAt)) : null
  const priceStartsLater = Boolean(priceStartsAt && priceStartsAt.getTime() > Date.now())
  const dirty = state === 'ready' && (JSON.stringify(draft) !== JSON.stringify(saved) || payment.dirty)
  const pendingTitle = id ? 'メニューを編集' : 'メニューを作る'
  const title = resolveResourceTitle({ name: editing?.name, loaded: state === 'ready', pendingTitle })
  usePageTitle(title)
  usePageCrumbs([{ label: 'メニュー管理', href: LIST_HREF }])
  const exceedsPriceLimit = (!editing || priceChanged) && Number(draft.price) > 1_000_000
  const nameValid = draft.name.trim() !== ''
  const priceValid = draft.price !== '' && Number.isInteger(Number(draft.price)) && Number(draft.price) >= 0 && !exceedsPriceLimit
  const valid = nameValid && priceValid
  const durationError = !course ? undefined : draft.duration === '' ? '所要時間を入力してください。' : !Number.isInteger(Number(draft.duration)) || Number(draft.duration) < 15 || Number(draft.duration) > 600 ? '所要時間は15〜600分の整数で入力してください。' : undefined
  const guideFormReady = valid && !durationError
  const priceError = draft.price === '' ? undefined : Number(draft.price) < 0 ? '値段は0円以上で入れてください。' : exceedsPriceLimit ? '値段は1,000,000円以下で入れてください。' : !Number.isInteger(Number(draft.price)) ? '値段は整数で入れてください。' : undefined
  const saveDisabledReason = courseSaved ? '保存済みです' : !valid
    ? priceError ? '値段を確認してください。' : '名前と値段を入力してください。'
    : durationError ?? (!guideCanSave ? 'ガイドの「次へ」で保存の手順に進んでください。' : editing && !dirty ? '変更していません' : undefined)
  /*
   * 押せる保存：名前・値段・（コースは）所要時間が空でも［保存する］を押せ、押すと保存せずに
   * 足りない欄を赤くして移り、「保存できません。〜を入れてください。」を出す。保存済み・値段や所要時間の形式の誤り・画像の取り込み中・競合は今までどおり。
   */
  const fields = useFormErrors()
  fields.define('name', course ? 'コースの名前' : 'メニューの名前', () => (draft.name.trim() ? null : '名前を入力してください。'), { required: true })
  fields.define('price', course ? '1名の値段' : '値段', () => (draft.price !== '' ? null : '値段を入力してください。'), { required: true })
  // 分類が無いと、お酒をデリバリーから外せない。
  const categoryRequired = !course && deliveryOn
  fields.define('category', '分類', () => (!categoryRequired || draft.category ? null : '分類を選んでください。'), { required: categoryRequired })
  fields.define('duration', '所要時間', () => (!course || draft.duration !== '' ? null : '所要時間を入力してください。'), { required: course })
  const missingReason = courseSaved ? null : missingInputsReason([
    { label: course ? 'コースの名前' : 'メニューの名前', value: draft.name },
    { label: course ? '1名の値段' : '値段', value: draft.price },
    ...(course ? [{ label: '所要時間', value: draft.duration }] : []),
    ...(categoryRequired ? [{ label: '分類', value: draft.category }] : []),
  ])
  const formatReason = priceError ? '値段を確認してください。' : course && draft.duration !== '' && durationError ? durationError : undefined
  const saveBlockedReason = courseSaved ? '保存済みです' : !guideCanSave ? 'ガイドの「次へ」で保存の手順に進んでください。' : missingReason ? formatReason : saveDisabledReason

  const [confirmationScope, setConfirmationScope] = useState('')
  const [confirmedRevision, setConfirmedRevision] = useState<number | null>(null)
  const confirmationVersion = useRef({ key: contextKey, generation: 0 })
  if (confirmationVersion.current.key !== contextKey) confirmationVersion.current = { key: contextKey, generation: confirmationVersion.current.generation + 1 }
  const currentConfirmationScope = JSON.stringify([contextKey, confirmationVersion.current.generation])
  const mutationContext = useRef<{ key: string; menuSignature: string | null; published: boolean }>({ key: contextKey, menuSignature: null, published: false })
  if (mutationContext.current.key !== contextKey) mutationContext.current = { key: contextKey, menuSignature: null, published: false }
  useEffect(() => { setBusy(false); setDeleting(false); setConfirmingPrice(false); setConfirmingPublish(false); setCourseSaved(false); setPublishedAfterPartialSave(false); setMenuConflict(false); setError(null) }, [contextKey])

  function saveGuardMessage(version: number | null, isCurrent: () => boolean): string | null {
    if (!canEdit) return 'この操作を行う権限がありません。権限を確認してください。'
    if (!selectedAccountId || !isCurrent()) return '対象のアカウントまたはメニューが切り替わりました。画面を確認してやり直してください。'
    if (menuConflict) return 'ほかの人が変更しました。最新を読み込むと入力は消えます。'
    if (courseSaved) return 'このメニューは保存済みです。'
    if (imageUploading) return '画像を取り込んでいます。完了してからもう一度お試しください。'
    if (!guideFormReady || !guideCanSave) return saveDisabledReason ?? '入力内容を確認してから、もう一度お試しください。'
    if (editing && !dirty) return '変更がありません。内容を確認してからもう一度お試しください。'
    if (editing && (!Number.isSafeInteger(version) || !version)) return 'メニューの版を確認できませんでした。画面を読み直してからもう一度お試しください。'
    return null
  }

  function removeGuardMessage(isCurrent: () => boolean): string | null {
    if (!canEdit) return 'この操作を行う権限がありません。権限を確認してください。'
    if (menuConflict) return 'ほかの人が変更しました。最新を読み込むと入力は消えます。'
    if (!editing || !selectedAccountId || !isCurrent()) return '削除する対象を確認できませんでした。画面を確認してやり直してください。'
    if (!Number.isSafeInteger(confirmedRevision) || !confirmedRevision) return 'メニューの版を確認できませんでした。画面を読み直してからもう一度お試しください。'
    return null
  }

  function confirmScopeMismatch(): false {
    setError('対象のアカウントまたはメニューが切り替わりました。画面を確認してやり直してください。')
    return false
  }

  async function save(version = confirmedRevision) {
    const isCurrent = captureResource()
    const blocked = saveGuardMessage(version, isCurrent)
    if (blocked) {
      setError(blocked)
      return false
    }
    const accountId = selectedAccountId!
    const attempt = mutationContext.current
    const stillHere = () => isCurrent() && mutationContext.current === attempt
    setBusy(true); setError(null); setImageError(null)
    const body = {
      kind: draft.kind, name: draft.name, price: Number(draft.price), durationMinutes: course ? Number(draft.duration) : null,
      description: draft.description.trim() || null,
      ...(course || draft.category === (editing?.category ?? '') ? {} : { category: draft.category || null }),
      ...(course
        ? (!editing || JSON.stringify(draft.photos) !== JSON.stringify(readRestaurantCoursePhotos(editing.photo_gallery_json, editing.image_media_id))
          ? { photos: draft.photos } : {})
        : (editing && draft.imageMediaId === (editing.image_media_id ?? null) ? {} : { imageMediaId: draft.imageMediaId })),
      effectiveAt: draft.effectiveAt ? datetimeLocalJstToUtcIso(draft.effectiveAt) : null,
      allergens: draft.allergens,
      servicePeriods: draft.period === 'both' ? ['lunch', 'dinner'] : [draft.period],
    }
    try {
      if (editing) {
        const updateBody = { ...body, expectedVersion: version!, ...(editing.status === 'draft' && draft.status === 'active' ? { status: 'active' } : {}) }
        const signature = JSON.stringify([editing.id, updateBody])
        if (attempt.menuSignature !== signature) {
          await restaurantTestApi.updateMenu(accountId, editing.id, updateBody)
          attempt.menuSignature = signature
          if (updateBody.status === 'active') {
            attempt.published = true
            if (stillHere()) setPublishedAfterPartialSave(true)
          }
        }
        if (editing.kind === 'course') await payment.save(editing.id)
        if (!stillHere()) return
        notifySaved(priceChanged ? (priceStartsLater ? '価格変更を確定しました。指定した開始日時に反映します。' : '価格を変更しました。') : 'メニューを更新しました。')
      } else {
        if (!storeId) throw new Error('store_missing')
        await restaurantTestApi.createMenu(accountId, { storeId, ...body, status: draft.status })
        if (!stillHere()) return
        notifySaved(draft.status === 'draft' ? '下書きのメニューを追加しました。' : 'メニューを公開しました。')
      }
      if (!stillHere()) return
      writeGuideDraft(guideCourseKey, null)
      setSaved(draft)
      if (awaitingGuide) setCourseSaved(true)
      if (course || (draft.status === 'active' && (!editing || editing.status === 'draft'))) emitGuideSignal('menu.save', accountId)
      if (awaitingGuide) return true
      router.push(LIST_HREF)
      return true
    } catch (cause) {
      if (!stillHere()) return
      if (cause instanceof ApiError && cause.code === 'menu_confirmation_conflict') {
        setDeleting(false); setConfirmingPrice(false); setConfirmingPublish(false); setConfirmedRevision(null)
        setMenuConflict(true)
        setError('ほかの人が変更しました。最新を読み込むと入力は消えます。')
        return false
      }
      /* お支払いの版が古い（409）ときは共通の帯と比べる窓で選んでもらう。ページの中身は保存済み。 */
      if (cause instanceof PaymentConflictError) {
        if (attempt.published) setPublishedAfterPartialSave(true)
        setSaved(draft)
        setError('メニュー本体は保存しました。お支払いの設定は、閉じて最新の内容と比べてください。')
        return false
      }
      if (attempt.published) {
        setPublishedAfterPartialSave(true)
        setDraft((current) => ({ ...current, status: 'active' }))
        setSaved((current) => ({ ...current, status: 'active' }))
      }
      saveErrors.capture(cause)
      if (cause instanceof ApiError && cause.code === 'MENU_IMAGE_UNAVAILABLE') setImageError('選択した画像を利用できません。登録メディアから選び直してください。')
      setError(attempt.published
        ? 'メニュー本体は公開して保存しました。お支払いの設定を保存できませんでした。内容を確認してもう一度お試しください。'
        : '保存できませんでした。入力を確かめて、もう一度お試しください。')
      return false
    } finally {
      if (stillHere()) setBusy(false)
    }
  }

  async function remove() {
    const isCurrent = captureResource()
    const blocked = removeGuardMessage(isCurrent)
    if (blocked) {
      setError(blocked)
      return false
    }
    const target = editing!
    const accountId = selectedAccountId!
    const attempt = mutationContext.current
    const stillHere = () => isCurrent() && mutationContext.current === attempt
    setBusy(true); setError(null)
    try {
      await fetchApi(`/api/restaurant-test/menus/${encodeURIComponent(target.id)}?account_id=${encodeURIComponent(accountId)}`, { method: 'DELETE', body: JSON.stringify({ expectedVersion: confirmedRevision }) })
      if (!stillHere()) return
      notifySaved('メニューを削除しました。')
      setSaved(draft)
      router.push(LIST_HREF)
      return true
    } catch (error) {
      if (!stillHere()) return
      if (error instanceof ApiError && error.code === 'menu_confirmation_conflict') {
        setDeleting(false); setConfirmedRevision(null); setMenuConflict(true)
        setError('ほかの人が変更しました。最新を読み込むと入力は消えます。')
        return false
      }
      setError(japaneseDetailOf(error) || '削除できませんでした。')
      return false
    } finally {
      if (stillHere()) setBusy(false)
    }
  }

  const phoneValue: CustomerSampleValue = {
    kind: draft.kind, name: draft.name.trim() || (course ? 'コースの名前' : 'メニューの名前'),
    price: draft.price !== '' && Number.isFinite(Number(draft.price)) ? Number(draft.price) : null,
    description: draft.description.trim() || null,
    durationMinutes: course && draft.duration !== '' && !durationError ? Number(draft.duration) : null,
    servicePeriods: draft.period === 'both' ? ['lunch', 'dinner'] : [draft.period],
    allergens: draft.allergens,
  }
  const phonePhotos = course ? draft.photos : draft.imageMediaId ? [{ mediaId: draft.imageMediaId, x: 50, y: 50 }] : []
  const phone = <CustomerSample key={contextKey} accountId={storeAccountId} storeName={storeIdentity?.name ?? ''} value={phoneValue} photos={phonePhotos} />

  if (!selectedAccountId) return <PageLoadFrame title={title}>{<ListState kind="empty" title="アカウントを選択してください。" />}</PageLoadFrame>
  if (state === 'loading') return <PageLoadFrame title={title}>{<ListState kind="loading" title="メニューを読み込んでいます" />}</PageLoadFrame>
  if (state === 'error') return <PageLoadFrame title={title}>{<ListState kind="error" title="メニューを読み込めませんでした" onRetry={() => load()} />}</PageLoadFrame>
  if (id && !editing) return <PageLoadFrame title={title}>{<TargetMissing kind="unspecified" title="このメニューは見つかりません" description="一覧から、変更するメニューを選び直してください。" backHref={LIST_HREF} backLabel="メニュー管理へ戻る" />}</PageLoadFrame>

  const draftItem = editing?.status === 'draft'
  const durationOptions = !draft.duration
    ? [{ value: '', label: '所要時間を選ぶ', disabled: true }, ...COURSE_DURATION_OPTIONS]
    : !durationError && !COURSE_DURATION_MINUTES.includes(Number(draft.duration))
      ? [...COURSE_DURATION_MINUTES, Number(draft.duration)].sort((a, b) => a - b).map(durationOption)
      : COURSE_DURATION_OPTIONS
  const durationField = course ? <div data-guide-anchor="menu.duration" data-guide-ready={!durationError || undefined}>
              <Field label="所要時間" htmlFor="rs-menu-duration" required error={draft.duration ? durationError : fields.error('duration') ?? undefined} note="30分〜6時間・30分きざみ">
                <SaveErrorField names={['durationMinutes', 'duration', 'draft.duration']}>
                  <span {...fields.bind('duration')}><Select id="rs-menu-duration" aria-label="所要時間" size="full" value={draft.duration} options={durationOptions}
                    onChange={duration => setDraft(current => ({ ...current, duration }))} /></span>
                </SaveErrorField>
              </Field>
            </div> : null
  /* 必須の判定はそのまま。空のコースは予約の候補に出ないことを、選ぶまで知らせる。 */
  const durationMissingNotice = course && draft.duration === '' ? <Notice tone="warn">{COURSE_DURATION_BOOKING_REASON}</Notice> : null
  const periodField = <Field label="出す時間帯" required>
                <SaveErrorField names={['period', 'draft.period']}><Select aria-label="提供時間" size="full" value={draft.period}
                  onChange={(value) => setDraft({ ...draft, period: value === 'lunch' || value === 'dinner' ? value : 'both' })}
                  options={[{ value: 'lunch', label: 'ランチ' }, { value: 'dinner', label: 'ディナー' }, { value: 'both', label: 'ランチ・ディナー' }]} /></SaveErrorField>
              </Field>

  const publishStatusField = !editing || draftItem ? <div data-guide-anchor="menu.status" data-guide-ready>
            <Field label="保存する状態" required help="下書きは、お客さまに見せるメニューには出ません。内容を確かめてから公開できます。">
              <SaveErrorField names={['status', 'draft.status']}><Select aria-label="保存する状態" size="full" value={draft.status} disabled={publishedAfterPartialSave} onChange={(value) => { if (publishedAfterPartialSave) return; setDraft({ ...draft, status: value === 'active' ? 'active' : 'draft' }) }} options={[{ value: 'draft', label: '下書き' }, { value: 'active', label: '公開' }]} /></SaveErrorField>
            </Field>
            {publishedAfterPartialSave ? <p className="text-body" role="status">メニューは公開済みです（下書きには戻せません）。公開を止めるには一覧の「…」から［停止］を選んでください。</p> : null}
          </div> : null

  return (
    <SaveErrorScope errors={saveErrors}>
      <CreatePage
        boardId="mauOC"
        dirty={dirty}
        busy={busy}
        readOnly={!canEdit}
        title={title}
        help={<>コースと単品の名前・値段・提供時間・アレルギーと、お支払いの方法を決めます。価格変更は確認して保存すると確定します。</>}
        preview={phone}
        previewLabel="お客さまの見え方を見る"
        previewTitle="お客さまの見え方"
        destructive={editing ? <Button variant="text" textTone="danger" lockedReason={editLock} onClick={() => { if (!canEdit) return; setConfirmationScope(currentConfirmationScope); setConfirmedRevision(editing.confirmation_revision); setError(null); setDeleting(true) }} disabled={!canEdit || busy || menuConflict}>削除する</Button> : undefined}
        footerActions={<>
          <Button onClick={() => { writeGuideDraft(guideCourseKey, null); router.push(LIST_HREF) }} disabled={busy}>キャンセル</Button>
          {/* はじめの設定ガイド⑥の手順3/3（枠14 hYTr8）の光らせる先。 */}
          <Button data-guide-anchor="menu.save" variant="primary" busy={busy} lockedReason={editLock} disabled={!canEdit || imageUploading || menuConflict || Boolean(saveBlockedReason)} disabledReason={imageUploading ? '画像を取り込んでいます。' : saveBlockedReason} missingInput={{ reason: missingReason, onPress: () => { if (!canEdit) return; setError(null); fields.submit() } }} onClick={() => {
            if (!canEdit) return
            const version = editing?.confirmation_revision ?? null
            const publishing = (!editing || (draftItem && !publishedAfterPartialSave)) && draft.status === 'active'
            if (!publishing && !priceChanged) return save(version)
            setConfirmationScope(currentConfirmationScope)
            setConfirmedRevision(version)
            setError(null)
            if (publishing) setConfirmingPublish(true)
            else setConfirmingPrice(true)
          }}><Check size={16} aria-hidden="true" />{editing ? '保存する' : '保存して追加する'}</Button>

        </>}
      >
        {error ? <Notice tone="danger" role="alert">{error}{menuConflict ? <Button busyLabel="読み込んでいます…" widthReserve="idle" onClick={() => load()}>最新を読み込む</Button> : null}</Notice> : null}
        {canEdit ? (<>
          <Card variant="form" gap="normal">
            <CardHeader size="stacked" title="基本" />
            {/* 種類で下の欄が変わるので、いちばん先に選ぶ。 */}
            <SettingsFormRow layout="columns" columns={2}>
              <Field label="種類" required>
                <SaveErrorField names={['kind', 'draft.kind']}><Select aria-label="種類" size="full" value={draft.kind} onChange={(value) => setDraft({ ...draft, kind: value === 'a_la_carte' ? 'a_la_carte' : 'course' })} options={[{ value: 'course', label: 'コース' }, { value: 'a_la_carte', label: '単品' }]} /></SaveErrorField>
              </Field>
              {publishStatusField}
            </SettingsFormRow>
            <SettingsFormRow layout="columns" columns={3}>
              <div data-guide-anchor="menu.name" data-guide-ready={nameValid || undefined}>
                <Field label={course ? 'コースの名前' : 'メニューの名前'} htmlFor="rs-menu-name" required error={fields.error('name') ?? undefined}>
                  <SaveErrorField names={['name', 'draft.name']}><TextField {...fields.bind('name')} id="rs-menu-name" aria-label="メニュー名" required value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} /></SaveErrorField>
                </Field>
              </div>
              <div data-guide-anchor="menu.price" data-guide-ready={priceValid || undefined}>
                <Field label={course ? '1名の値段（税込）' : '値段（税込）'} htmlFor="rs-menu-price" required error={priceError ?? fields.error('price') ?? undefined}>
                  <SaveErrorField names={['price', 'draft.price']}><NumberInput {...fields.bind('price')} id="rs-menu-price" aria-label="価格（税込）" unit="円" type="number" min={0} required value={draft.price} onChange={(event) => setDraft({ ...draft, price: event.target.value })} /></SaveErrorField>
                </Field>
              </div>
              {durationField}
            </SettingsFormRow>
            {durationMissingNotice}
          </Card>
          <Card variant="form" gap="normal">
            <CardHeader size="stacked" title="お客さまへの説明" />
            <Field label="メニューの説明" htmlFor="rs-menu-description" note="お客さまがメニューを押すと出ます。コースの内容・品数・何名から、などを書けます（2,000文字まで）">
              <SaveErrorField names={['description', 'draft.description']}><TextArea id="rs-menu-description" aria-label="メニューの説明" rows={4} maxLength={2000} placeholder={DESCRIPTION_EXAMPLE} value={draft.description} onChange={event => setDraft({ ...draft, description: event.target.value })} /></SaveErrorField>
            </Field>
            {!course ? <Field label="メニューの画像" error={imageError ?? undefined}>
              <MediaSlot title="画像を追加" accept="image/png,image/jpeg,image/gif,image/webp" maxBytes={10 * 1024 * 1024}
                scope={JSON.stringify([contextKey, storeAccountId, draft.imageMediaId])} disabled={busy || !storeAccountId}
                lockedReason={!canEdit ? '閲覧のみの権限では画像を変更できません。' : undefined}
                onBusyChange={setImageUploading}
                upload={async (file, progress) => {
                  if (!storeAccountId) throw new Error('店舗にLINEアカウントを設定してください。')
                  const lease = uploadPermission.current
                  const allowed = () => uploadPermission.current === lease && lease.canEdit
                  const result = await uploadToMediaLibrary(file, storeAccountId, 'image', progress, allowed)
                  return result.item.id
                }}
                onChange={imageMediaId => { setImageError(null); setDraft(current => ({ ...current, imageMediaId })) }} />
              <RegisteredImageSelect accountId={storeAccountId} imageId={draft.imageMediaId} imageName={mediaName} disabled={busy || imageUploading}
                onSelect={media => { setImageError(null); setDraft(current => ({ ...current, imageMediaId: media.id })); setMediaName(media.filename) }}
                onRemove={() => { setImageError(null); setDraft(current => ({ ...current, imageMediaId: null })) }} />
            </Field> : null}
          </Card>
          {course ? <CoursePhotos key={JSON.stringify([storeAccountId, editing?.id])} accountId={storeAccountId}
            photos={draft.photos} disabled={busy} error={imageError} onChange={photos => {
              setImageError(null)
              setDraft(current => ({ ...current, photos, imageMediaId: photos[0]?.mediaId ?? null }))
            }} /> : null}
          <Card variant="form" gap="normal">
            <SettingsFormRow layout="columns" columns={3}>
              {!course && deliveryOn ? <Field label="分類" required error={fields.error('category') ?? undefined} note="デリバリーの画面で、料理を分けて出します。お酒はデリバリーに出しません"><SaveErrorField names={['category', 'draft.category']}><span {...fields.bind('category')}><Select aria-label="分類" size="full" value={draft.category} onChange={(value) => setDraft({ ...draft, category: value })} options={[{ value: '', label: '分類を選ぶ', disabled: true }, ...MENU_CATEGORIES.map((value) => ({ value, label: value }))]} /></span></SaveErrorField></Field> : null}
              {periodField}

              <Field label={editing ? '新しい価格の開始日時' : '価格の開始日時'} htmlFor="rs-menu-effective">
                <SaveErrorField names={['effectiveAt', 'draft.effectiveAt', 'effective_at', 'draft.effective_at']}><DateTimeField id="rs-menu-effective" aria-label={editing ? '新しい価格の開始日時' : '価格の開始日時'} value={draft.effectiveAt} onChange={(next) => setDraft({ ...draft, effectiveAt: next })} /></SaveErrorField>
              </Field>
            </SettingsFormRow>
            <Field label="アレルギー">
              <SaveErrorField names={['allergens', 'draft.allergens']}><AllergyField accountId={storeAccountId} value={JSON.stringify(draft.allergens)} onChange={value => setDraft(current => ({ ...current, allergens: allergyValues(value) }))} /></SaveErrorField>
            </Field>
            <p className={styles.note}>{editing
              ? `価格を変える場合は保存時に確認します。開始日時を空欄にすると保存後すぐに反映します。現在の価格は${formatYen(editing.price)}です。`
              : '公開すると、お客さまのメニューに出ます。コースは、予約のコース選びにも出ます。'}</p>
          </Card>
          {!course && deliveryOn && storeAccountId ? <MenuDeliveryCard accountId={storeAccountId} menuId={editing?.id ?? null} alcohol={draft.category === 'お酒'} /> : null}
        </>) : (
          <>{durationMissingNotice} <CreateSummaryCard title="メニューの内容" description={editing?.pendingPrice != null ? (editing.priceChangeStatus === 'approved' ? '確定した新価格は指定した開始日時に反映します。' : '以前の価格変更申請が残っています。メニュー一覧から確認してください。') : undefined} rows={[
            { label: '種類', value: draft.kind === 'course' ? 'コース' : '単品' },
            { label: 'メニュー名', value: draft.name || emptyValue('unconfigured') },
            { label: '価格（税込）', value: editing ? formatYen(editing.price) : emptyValue('unconfigured') },
            ...(editing?.pendingPrice != null ? [{ label: '変更予定の価格', value: formatYen(editing.pendingPrice) }] : []),
            { label: '提供時間', value: editing ? periodLabel(storedStringList(editing.service_periods_json)) : emptyValue('unknown') },
            { label: '所要時間', value: editing ? courseDurationLabel(editing) : emptyValue('unknown') },
            { label: 'アレルギー', value: draft.allergens.join('、') || emptyValue('unconfigured') },
            { label: '変更後の価格の開始日時', value: editing?.pendingEffectiveAt ? polishFormatDateTime(new Date(editing.pendingEffectiveAt)) : emptyValue('unconfigured') },
          ]} />
          {!course ? <Card variant="form"><Field label="メニューの画像"><MediaSlot title="画像を追加" onFile={() => {}} lockedReason="閲覧のみの権限では画像を変更できません。" /></Field></Card> : null}</>
        )}
        {course && editing ? (
          <Card variant="form" gap="normal">
            <CardHeader size="stacked" title="お支払い" help={<PaymentHelp saved />} />
            <MenuPaymentFields state={payment} name="course" price={draft.price === '' ? editing.price : Number(draft.price)} people={1} readOnly={!canSetPayment} />
          </Card>
        ) : course && canEdit ? <div className={styles.noteRow}><p className={styles.note}>お支払いの方法は、コースを追加したあとにこのページで決められます。</p><PaymentHelp saved={false} /></div> : null}
      </CreatePage>
      <ConfirmDialog open={deleting && confirmationScope === currentConfirmationScope} title="このメニューを削除しますか？" description={`「${editing?.name ?? ''}」を削除します。予約や設定で使われていないメニューだけ削除できます。元に戻せません。`}
        confirmLabel="削除する" destructive busy={busy} onCancel={() => setDeleting(false)} error={error || undefined} onSuccess={() => setDeleting(false)} onConfirm={() => confirmationScope === JSON.stringify([confirmationVersion.current.key, confirmationVersion.current.generation]) ? remove() : confirmScopeMismatch()}><OperationTargetSummary accounts={[{ id: selectedAccountId ?? '' }]} store={{ id: storeId ?? '', name: storeIdentity?.accountId === selectedAccountId && storeIdentity.id === storeId ? storeIdentity.name : null }} /></ConfirmDialog>
      <ConfirmDialog open={confirmingPrice && confirmationScope === currentConfirmationScope} title="価格変更を確定しますか？" guideSlot="menu.save"
        description={`${editing?.name ?? 'メニュー'}の価格を${formatYen(editing?.price ?? 0)}から${formatYen(Number(draft.price))}へ変更します。${priceStartsLater && priceStartsAt ? `${polishFormatDateTime(priceStartsAt)}に新価格を反映します。` : '保存後すぐに新価格を反映します。'}`}
        confirmLabel="確定して保存する" busy={busy} onCancel={() => setConfirmingPrice(false)} error={error || undefined} confirmDisabled={Boolean(payment.conflict.conflict)} confirmDisabledReason="閉じてお支払いの最新の内容と比べてください。" onSuccess={() => setConfirmingPrice(false)} onConfirm={() => confirmationScope === JSON.stringify([confirmationVersion.current.key, confirmationVersion.current.generation]) ? save() : confirmScopeMismatch()}><OperationTargetSummary accounts={[{ id: selectedAccountId ?? '' }]} store={{ id: storeId ?? '', name: storeIdentity?.accountId === selectedAccountId && storeIdentity.id === storeId ? storeIdentity.name : null }} /></ConfirmDialog>
      <ConfirmDialog open={confirmingPublish && confirmationScope === currentConfirmationScope} title="このメニューを公開しますか？" guideSlot="menu.save" description="保存すると、予約などで使えるメニューになります。名前・価格・提供時間を確かめてください。価格の変更は指定した開始日時から反映されます。"
        confirmLabel={editing ? '公開して保存する' : '公開して追加する'} busy={busy} error={error || undefined} confirmDisabled={Boolean(payment.conflict.conflict)} confirmDisabledReason="閉じてお支払いの最新の内容と比べてください。" onCancel={() => setConfirmingPublish(false)} onSuccess={() => setConfirmingPublish(false)} onConfirm={() => { if (confirmationScope !== JSON.stringify([confirmationVersion.current.key, confirmationVersion.current.generation])) return confirmScopeMismatch(); if (priceChanged) { setConfirmingPrice(true); return true }; return save() }}><OperationTargetSummary accounts={[{ id: selectedAccountId ?? '' }]} store={{ id: storeId ?? '', name: storeIdentity?.accountId === selectedAccountId && storeIdentity.id === storeId ? storeIdentity.name : null }} /></ConfirmDialog>
    </SaveErrorScope>
  )
}

export default function RestaurantMenuEditPage() {
  return <Suspense fallback={<PageLoadFrame title="メニューを編集"><ListState kind="loading" /></PageLoadFrame>}><PageResourceScope queryKeys={['id', 'store']}><MenuEditBody /></PageResourceScope></Suspense>
}
