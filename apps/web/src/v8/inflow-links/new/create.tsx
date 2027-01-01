'use client'
import { missingInputsReason } from '@/lib/required-input-reason'

import { contentExcerpt } from '@/lib/broadcast-summary'

import RouteNameField from '../name-field'
import Checkbox from '@/components/shared/checkbox'
import { ENTRY_DELIVERY_TITLE, NOTHING_DELIVERED_MESSAGE, RUN_COMMON_LABEL, RUN_COMMON_NOTE, deliversNothing, firstMessageTemplates } from '../route-form'

import { PreviewFirst } from '@/components/templates/preview-first'
import FolderSelect from '@/components/shared/folder-select'

import { requiredText } from '@/lib/form-requirement'
const FIELD_REQUIREMENTS = {
  name: requiredText("リンク名を入力してください"),
}


import { notifySaved } from '@/components/shared/toast'
import Toggle, { ToggleField } from '@/components/shared/toggle'
import { formatDate as polishFormatDate } from '@/lib/format'
import { createPageReturnHref } from '@/components/shared/create-page'
import { SaveConflictBand, SaveConflictCompareTable } from '@/components/shared/save-conflict'
import { useSearchParams } from 'next/navigation'
import { useListNavigationRouter as useRouter } from '@/components/shared/list-navigation'
import { Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowLeftRight, Link2, RefreshCw, TriangleAlert } from 'lucide-react'
import type { ApiResponse, CreateEntryRouteInput, EntryRoute, EntryRouteGenre, Scenario, Tag, TagGroup, TrafficPool, Template } from '@line-crm/shared'
import { ApiError, api, type BroadcastMessageAsset } from '@/lib/api'
import { isPoolsFeatureAvailable } from '@/lib/pools-availability'
import { useUnsavedGuard } from '@/lib/use-unsaved-guard'
import QrDialog, { type QrRoute } from '../qr-dialog'
import StoppedPublishedDialog from './stopped-published-dialog'
import { useAccount } from '@/contexts/account-context'
import { UnsavedLeaveDialog } from '@/lib/unsaved-leave-dialog'
import { usePageCrumbs, usePageTitle } from '@/components/shell/page-chrome'
import { CreatePage } from '@/components/templates'
import Notice from '@/components/shared/notice'
import ListState from '@/components/shared/list-state'
import Button from '@/components/shared/button'
import Card, { CardHeader } from '@/components/shared/card'
import Dialog from '@/components/shared/dialog'
import LinePreview, { LinePreviewMessage } from '@/components/shared/line-preview'
import { describeApiFailure, isForbidden } from '@/components/shared/api-error-message'
import Select from '@/components/shared/select'
import { EntityKindDialog, EntityKindPickerField } from '@/components/shared/entity-picker-sources'
import { TextField } from '@/components/shared/text-field'
import { focusField } from '../focus-field'
import { groupTagsByFolder } from './tag-options'
import CouponSettings, { type CouponSettingsValue } from '../coupon-settings'
import styles from './create.module.css'
import { Field, FieldError } from '@/components/shared/form-controls'
import { SaveErrorField, SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import ActionList from '@/components/shared/action-list'
import { EntityPickerField } from '@/components/shared/entity-picker'
import EntitySelect, { entityOptionMetadata } from '@/components/shared/entity-select'
import { SettingsFormRow } from '@/components/shared/settings-form-card'

/*
 * ★V8 友だち追加URLを作る（Pencil：作る ・競合 ・競合の比べ ）。
 *
 * 型（CreatePage）に、4つの段（どこに置くか・クーポン・友だちになったとき・発行される URL）と、
 * 右の列（お客さまの進む順・スマホの見え方）、下の帯を渡す。
 *
 * 聞く項目・保存の口・送る形・失敗の扱いは今の作る画面（app/inflow-links/new/page.tsx）と同じ
 * （BEHAVIOR.md）。違うのは見せ方だけ：
 * - 競合：発行が 409（見分けるための文字が使用中）で返ったら、板の頭の下に帯を出す
 * - 違いを比べる：違う項目だけを並べた窓。「最新を取り込んで直す」で保存されている値を入力へ写す
 */

/* ref は口（entry-routes.ts）と同じ `[A-Za-z0-9_-]{1,64}`。 */
const REF_PATTERN = /^[A-Za-z0-9_-]{1,64}$/

/** 名前から ref の候補を作る。日本語からは作れないので空にする。 */
function suggestRef(name: string): string {
  const ascii = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return /^[a-z0-9]/.test(ascii) ? ascii.slice(0, 64) : ''
}

/** 名前から作れないとき（日本語の名前など）の末尾の文字。英小文字と数字だけで、重なったら作り直す。 */
export function randomRef(): string {
  const alphabet = 'abcdefghijkmnpqrstuvwxyz23456789'
  const bytes = crypto.getRandomValues(new Uint8Array(8))
  return `line-${Array.from(bytes, (byte) => alphabet[byte % alphabet.length]).join('')}`
}

/** 自動で作り直して発行し直す回数の上限。 */
const AUTO_REF_RETRIES = 3

/** 保存日時（実データ）を「M月d日 H:mm」にする。壊れていたら出さない。 */
function formatSavedAt(value: string): string {
  return polishFormatDate(value, { style: 'detail', fallback: '' })
}

const UNVERIFIED_PUBLISH = '発行できたかを確かめられませんでした。一覧で同じ名前のURLが無いかを見てから、もう一度発行してください。'

/** この店に、送った中身どおりに作られたリンクか（名前だけの一致では自分の物と見なさない）。 */
function sameRoute(route: EntryRoute, sent: CreateEntryRouteInput, accountId: string): boolean {
  const same = (a: unknown, b: unknown) => (a ?? null) === (b ?? null)
  return route.lineAccountId === accountId
    && route.name === sent.name
    && same(route.genre, sent.genre)
    && same(route.tagId, sent.tagId)
    && same(route.scenarioId, sent.scenarioId)
    && same(route.introTemplateId, sent.introTemplateId)
    && same(route.poolId, sent.poolId)
    && same(route.redirectUrl, sent.redirectUrl)
    && (route.runAccountFriendAddScenarios ?? true) === (sent.runAccountFriendAddScenarios ?? true)
    && route.isActive === (sent.isActive ?? true)
    && Boolean(route.couponEnabled) === Boolean(sent.couponEnabled)
    && (!sent.couponEnabled || (same(route.couponAssetId, sent.couponAssetId) && same(route.couponAudience, sent.couponAudience)))
}

type CandidateKindStatus = 'loading' | 'ready' | 'error' | 'forbidden'
/** 候補に無い操作の対象の呼び方。読み終えて無い時だけ「今は選べません」と言う。 */
function missingTitle(status: CandidateKindStatus): string {
  return status === 'loading' ? '読み込み中…' : status === 'error' ? '読み込めませんでした' : status === 'forbidden' ? '見る権限がありません' : '今は選べません'
}

export default function InflowCreateV8() {
  return (
    <Suspense fallback={<ListState kind="loading" />}>
      <InflowCreate />
    </Suspense>
  )
}

function InflowCreate() {
  const saveErrors = useSaveFormErrors()
  usePageTitle('友だち追加URLを作る')
  usePageCrumbs([{ label: 'ホーム', href: '/' }, { label: '友だち追加URL', href: '/inflow-links' }])
  const router = useRouter()
  /* `?name=`・`?ref=` で名前と見分けるための文字を入れて開ける（ほかの画面から「この名前で作る」）。 */
  const params = useSearchParams()
  const initialName = params.get('name') ?? ''
  const initialRef = params.get('ref') ?? ''
  const { selectedAccountId, selectedAccount } = useAccount()
  const saveScope = useRef({ accountId: selectedAccountId, active: true })
  if (saveScope.current.accountId !== selectedAccountId) saveScope.current = { accountId: selectedAccountId, active: true }
  useEffect(() => {
    const scope = saveScope.current
    scope.active = true
    return () => { scope.active = false }
  }, [selectedAccountId])
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [name, setName] = useState(initialName)
  const [genre, setGenre] = useState('')
  const [newGenre, setNewGenre] = useState('')
  const [genres, setGenres] = useState<EntryRouteGenre[]>([])
  const [candidatesError,setCandidatesError]=useState(false)
  const [candidatesLoading,setCandidatesLoading]=useState(true)
  const [kindStatus, setKindStatus] = useState<Record<'tag' | 'template' | 'scenario', CandidateKindStatus>>({ tag: 'loading', template: 'loading', scenario: 'loading' })
  const [candidatesRetry,setCandidatesRetry]=useState(0)
  /* 名前から作れない間に使う自動の文字。名前を打つたびには変えない。 */
  const [autoRef, setAutoRef] = useState(randomRef)
  const [refCode, setRefCode] = useState(() => initialRef || suggestRef(initialName) || autoRef)
  /* 発行できたリンク。QR と URL の窓を出し、閉じたら一覧へ戻る。 */
  const [published, setPublished] = useState<(QrRoute & { id: string; updatedAt: string }) | null>(null)
  const [refTouched, setRefTouched] = useState(initialRef !== '')
  const [tagId, setTagId] = useState('')
  const [scenarioId, setScenarioId] = useState('')
  const [introTemplateId, setIntroTemplateId] = useState('')
  const [coupon, setCoupon] = useState<CouponSettingsValue>({ couponEnabled: false, couponAssetId: null, couponAudience: 'new_friends' })
  const [couponOptions, setCouponOptions] = useState<BroadcastMessageAsset[]>([])
  const [runsCommon, setRunsCommon] = useState(true)
  const [warning, setWarning] = useState(false)
  const [poolId, setPoolId] = useState('')
  const [isActive, setIsActive] = useState(true)
  const [tags, setTags] = useState<Tag[]>([])
  const [, setTagGroups] = useState<TagGroup[]>([])
  const [scenarios, setScenarios] = useState<Scenario[]>([])
  const [pools, setPools] = useState<TrafficPool[]>([])
  const [templates, setTemplates] = useState<Template[]>([])
  /* 発行が 409（見分けるための文字が使用中）で返り、同じ文字の発行済みリンクが見つかったときだけ立つ。 */
  const [conflict, setConflict] = useState<EntryRoute | null>(null)
  const [showCompare, setShowCompare] = useState(false)

  useEffect(() => {
    setSaving(false)
    clearConflict()
    setCoupon({ couponEnabled: false, couponAssetId: null, couponAudience: 'new_friends' })
    setCouponOptions([])
  },[selectedAccountId])
  useEffect(()=>{
    let cancelled = false
    setCandidatesError(false)
    setCandidatesLoading(true)
    // 前のアカウントの候補を、次の一覧が届く前や読めなかった時に残さない。
    setTags([]); setScenarios([]); setTemplates([])
    setKindStatus({ tag: 'loading', template: 'loading', scenario: 'loading' })
    /* プールは補助データ。機能がオフでも発行画面は止めない。有効と分からない限り口を呼ばない。 */
    const poolsRequest: Promise<ApiResponse<TrafficPool[]>> = isPoolsFeatureAvailable().then((ok) =>
      ok ? api.pools.list({ suppressFeatureDisabledEvent: true }) : { success: false as const, error: 'feature_disabled' },
    )
    /* 候補は今のアカウントだけ（別アカウントの同名タグを混ぜない）。 */
    const accountParams = selectedAccountId ? { accountId: selectedAccountId } : undefined
    const statusOf = (result: PromiseSettledResult<{ success: boolean }>): CandidateKindStatus =>
      result.status === 'fulfilled' && result.value.success ? 'ready' : result.status === 'rejected' && isForbidden(result.reason) ? 'forbidden' : 'error'
    /* タグ・シナリオ・テンプレートの欄は、届いた種類から選べるようにする（ほかの口の返事を待たせない）。発行は全部そろうまで止めたまま。 */
    const arrive = <T extends { success: boolean }>(request: Promise<T>, kind: 'tag' | 'scenario' | 'template', apply: (value: T) => void) => {
      void Promise.allSettled([request]).then(([result]) => {
        if (cancelled) return
        if (result.status === 'fulfilled' && result.value.success) apply(result.value)
        setKindStatus((now) => ({ ...now, [kind]: statusOf(result) }))
      })
      return request
    }
    const tagsRequest = arrive(api.tags.list(accountParams), 'tag', (value) => { if (value.success) setTags(value.data) })
    const scenariosRequest = arrive(api.scenarios.list(accountParams), 'scenario', (value) => { if (value.success) setScenarios(value.data) })
    const templatesRequest = arrive(api.templates.list(undefined, selectedAccountId ?? undefined), 'template', (value) => { if (value.success) setTemplates(firstMessageTemplates(value.data as unknown as Array<Template & { publishedVersion?: number; question?: unknown }>)) })
    /* 追加先のグループ・タグのまとまり・フォルダも、届いたものから並べる。 */
    const receive = <T extends { success: boolean }>(request: Promise<T>, apply: (value: T) => void) => {
      void Promise.allSettled([request]).then(([result]) => {
        if (!cancelled && result.status === 'fulfilled' && result.value.success) apply(result.value)
      })
      return request
    }
    void Promise.allSettled([
      tagsRequest,
      scenariosRequest,
      receive(poolsRequest, (value) => { if (value.success) { setPools(value.data); setPoolId((now) => value.data.some((pool) => pool.id === now) ? now : '') } }),
      templatesRequest,
      receive(api.tagGroups.list(selectedAccountId), (value) => { if (value.success) setTagGroups(value.data) }),
      receive(api.entryRouteGenres.list(), (value) => { if (value.success) setGenres(value.data) }),
    ]).then(([t, s, p, tp, tg, g]) => {
      if (cancelled) return
      setCandidatesLoading(false)
      const required=[t,s,tp,tg,g]
      if(required.some(result=>result.status==='rejected'||!result.value.success)||p.status==='rejected'||(!p.value.success&&p.value.error!=='feature_disabled')){setCandidatesError(true);return}
    })
    return () => { cancelled = true }
    // 候補はアカウントごとに違う。切替後に古い候補のまま保存しないよう取り直す（入力は残す）。
  }, [selectedAccountId,candidatesRetry])

  /* 候補を最後まで読めて、今のアカウントに無いと分かった選択だけを数える。値は外さず、選び直すまで発行しない。 */
  const candidatesKnown = !candidatesLoading && !candidatesError
  const staleCount = candidatesKnown
    ? [tagId && !tags.some((tag) => tag.id === tagId), scenarioId && !scenarios.some((scenario) => scenario.id === scenarioId), introTemplateId && !templates.some((template) => template.id === introTemplateId)].filter(Boolean).length
    : 0
  const staleReason = staleCount ? `選んでいた候補のうち${staleCount}件は、今のアカウントにありません。選び直してください。` : null

  const validRef = REF_PATTERN.test(refCode)
  const workerBase = (process.env.NEXT_PUBLIC_API_URL ?? '').replace(/\/$/, '')
  /* ref が決まったときだけ見本の URL を作る（空欄で発行済みに見せない）。 */
  const previewUrl = validRef ? `${workerBase}/r/${refCode}` : ''

  const dirty = Boolean(
    (name && name !== initialName) || genre || newGenre || (refTouched && refCode && refCode !== initialRef)
    || coupon.couponEnabled || coupon.couponAssetId || tagId || scenarioId || introTemplateId || poolId || !isActive || !runsCommon,
  )
  const { leaveTarget, confirmLeave, cancelLeave, disarm } = useUnsavedGuard({ dirty, busy: saving })

  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})

  const validateFields = () => {
    setSaveError(null)
    const errors: Record<string, string> = {}
    if ((FIELD_REQUIREMENTS.name.check(name) !== null)) errors['ir-name'] = 'リンク名を入力してください'
    if (!validRef) errors['ir-ref'] = '半角英数字・_・ハイフンで1〜64文字にしてください'
    if (coupon.couponEnabled && !coupon.couponAssetId) errors['route-coupon'] = '渡すクーポンを選んでください'
    setFieldErrors(errors)
    if (Object.keys(errors).length) {
      focusField(Object.keys(errors)[0])
      return false
    }
    return true
  }

  /*
   * 発行は同時に1つだけ（続けて押しても1回）。作り直しの間も鍵は外さず、最後にだけ外す。
   * 末尾ごとに、この画面から見た持ち主を覚える（末尾を書き換えたら別の末尾として扱う）。
   * - 'unknown'：送ったが応答が分からず、作れたかをまだ確かめられていない。確かめられるまで、この末尾では送らない。
   * - 'foreign'：使用中と返り、ほかの人の物と分かった。応答が分からない時も自分の物として引き取らない。
   * 一度でも応答の分からなかった末尾は、使用中と返っても自動で作り直さない（自分の物が後から出来ていることがある）。
   */
  const publishingRef = useRef(false)
  const refOwners = useRef(new Map<string, 'unknown' | 'foreign'>())
  const everUnknown = useRef(new Set<string>())
  const doSave = async (confirmed = false): Promise<void> => {
    if (publishingRef.current || published) return
    if (!confirmed && validateFields() && deliversNothing({ runAccountFriendAddScenarios: runsCommon, scenarioId, introTemplateId, couponEnabled: coupon.couponEnabled })) { setWarning(true); return }
    setWarning(false)
    publishingRef.current = true
    try { await publishOnce() } finally { publishingRef.current = false; if (saveScope.current.active) setSaving(false) }
  }

  /*
   * 送った中身と同じリンクがこの店にあれば、発行済みとして出す。
   * 'adopted'＝出した、'absent'＝無かった、'unverified'＝一覧を読めず確かめられなかった。
   */
  const adoptIfCreated = async (sent: CreateEntryRouteInput, accountId: string): Promise<'adopted' | 'absent' | 'unverified'> => {
    let routes: EntryRoute[]
    try {
      const listed = await api.entryRoutes.list(accountId)
      if (!listed.success) return 'unverified'
      routes = listed.data
    } catch {
      return 'unverified'
    }
    const existing = routes.find((route) => route.refCode === sent.refCode && sameRoute(route, sent, accountId))
    if (!existing) return 'absent'
    notifySaved('友だち追加URLを発行しました。')
    disarm()
    setPublished({ id: existing.id, refCode: existing.refCode, name: existing.name, genre: existing.genre ?? null, isActive: existing.isActive, updatedAt: existing.updatedAt, couponEnabled: existing.couponEnabled ?? sent.couponEnabled })
    return 'adopted'
  }

  /* 発行の失敗は原文のまま出さない（403 は権限、409 は重複の立て直し、ほかは再試行の案内）。 */
  const publishOnce = async (refOverride?: string, autoRetry = 0): Promise<void> => {
    if(candidatesError || candidatesLoading || staleReason)return
    if (refOverride === undefined && !validateFields()) return
    const ref = (refOverride ?? refCode).trim()
    if (!selectedAccountId) {
      setSaveError('LINEアカウントを選んでください（画面上部で選べます）')
      return
    }
    const scope = saveScope.current
    const current = () => scope.active && saveScope.current === scope
    setSaving(true)
    setSaveError(null)
    const genreName = genre === '__new' ? newGenre.trim() : genre
    const sent: CreateEntryRouteInput = {
      name: name.trim(),
      genre: genreName || null,
      refCode: ref,
      tagId: tagId || null,
      scenarioId: scenarioId || null,
      introTemplateId: introTemplateId || null,
      poolId: poolId || null,
      redirectUrl: null,
      isActive,
      lineAccountId: selectedAccountId,
      ...(runsCommon ? {} : { runAccountFriendAddScenarios: false }),
      ...coupon,
    }
    if (refOwners.current.get(ref) === 'unknown') {
      /* 前に送って応答の分からなかった末尾：送る前に作れていたかを確かめる。確かめられない間は送らない。 */
      const found = await adoptIfCreated(sent, selectedAccountId)
      if (!current()) return
      if (found === 'adopted') { refOwners.current.delete(ref); return }
      if (found === 'unverified') { setSaveError(UNVERIFIED_PUBLISH); return }
      refOwners.current.delete(ref)
    }
    try {
      const res = await api.entryRoutes.create(sent)
      if (!current()) return
      if (!res.success) throw new Error(res.error)
      notifySaved('友だち追加URLを発行しました。')
      // 発行した直後に QR コードと URL を見せる（コピー・QR の保存はこの窓から）。閉じたら一覧へ戻る。
      disarm()
      setPublished({ id: res.data.id, refCode: res.data.refCode ?? ref, name: res.data.name ?? name.trim(), genre: res.data.genre ?? null, isActive: res.data.isActive ?? isActive, updatedAt: res.data.updatedAt, couponEnabled: res.data.couponEnabled ?? coupon.couponEnabled })
    } catch (error) {
      if (!current()) return
      const fieldFailure = saveErrors.capture(error);

      const known = error instanceof ApiError && error.status >= 400 && error.status < 500
      const taken = error instanceof ApiError && error.status === 409
      if (!known && refOwners.current.get(ref) !== 'foreign') {
        /* 応答が分からない：まず作れていたかを確かめる。確かめられなければ、確かめられるまでこの末尾では送らない。 */
        refOwners.current.set(ref, 'unknown')
        everUnknown.current.add(ref)
        const found = await adoptIfCreated(sent, selectedAccountId)
        if (found === 'adopted') { refOwners.current.delete(ref); return }
        if (!current()) return
        if (found === 'unverified') { setSaveError(UNVERIFIED_PUBLISH); return }
      }
      if (taken) refOwners.current.set(ref, 'foreign')
      if (taken && !everUnknown.current.has(ref) && !refTouched && autoRetry < AUTO_REF_RETRIES) {
        /* 自動で作った文字がほかのリンクと重なった。作り直してそのまま発行し直す（人が決めた文字は勝手に変えない）。 */
        const next = randomRef()
        setAutoRef(next)
        setRefCode(next)
        await publishOnce(next, autoRetry + 1)
        return
      }
      if (error instanceof ApiError && error.status === 409) {
        /* 見分けるための文字が使用中。同じ文字の発行済みリンクを探して比べられるようにする。 */
        const existing = await findRouteByRef(ref, selectedAccountId)
        if (!current()) return
        if (existing) {
          setConflict(existing)
          setShowCompare(false)
          { if (!fieldFailure)
          setSaveError(null) }
          return
        }
      }
      { if (!fieldFailure)
      setSaveError(describeApiFailure(error, '発行', {
        scope: 'store',
      })) }
    }
  }

  /* ref は全体で一意。まず今のアカウント、無ければ見える範囲の全部から同じ文字を探す。 */
  async function findRouteByRef(ref: string, accountId: string): Promise<EntryRoute | null> {
    const pick = (routes: EntryRoute[]): EntryRoute | null => routes.find((route) => route.refCode === ref) ?? null
    try {
      const scoped = await api.entryRoutes.list(accountId)
      if (scoped.success) {
        const hit = pick(scoped.data)
        if (hit) return hit
      }
      const all = await api.entryRoutes.list()
      if (all.success) return pick(all.data)
    } catch (saveFailure) {
      saveErrors.capture(saveFailure)
      // 探せないときは競合にしない。通常の失敗文を出す。
    }
    return null
  }

  function clearConflict(): void {
    if (conflict) {
      setConflict(null)
      setShowCompare(false)
    }
  }

  /* 「最新を取り込んで直す」：保存されている値を入力へ写す。文字は競合のままなので変えてから発行する。 */
  function loadLatestAndContinue(): void {
    if (!conflict) return
    setName(conflict.name)
    if (conflict.genre && genres.some((item) => item.name === conflict.genre)) {
      setGenre(conflict.genre)
      setNewGenre('')
    } else if (conflict.genre) {
      setGenre('__new')
      setNewGenre(conflict.genre)
    } else {
      setGenre('')
      setNewGenre('')
    }
    setTagId(conflict.tagId && tags.some((tag) => tag.id === conflict.tagId) ? conflict.tagId : '')
    setScenarioId(conflict.scenarioId && scenarios.some((scenario) => scenario.id === conflict.scenarioId) ? conflict.scenarioId : '')
    setIntroTemplateId(conflict.introTemplateId && templates.some((template) => template.id === conflict.introTemplateId) ? conflict.introTemplateId : '')
    setPoolId(conflict.poolId && pools.some((pool) => pool.id === conflict.poolId) ? conflict.poolId : '')
    setIsActive(conflict.isActive)
    setRunsCommon(conflict.runAccountFriendAddScenarios ?? true)
    setCoupon({ couponEnabled: conflict.couponEnabled ?? false, couponAssetId: conflict.couponAssetId ?? null, couponAudience: conflict.couponAudience ?? 'new_friends' })
    setShowCompare(false)
    setSaveError(null)
  }

  const tagName = tags.find((tag) => tag.id === tagId)?.name ?? null
  const scenarioName = scenarios.find((scenario) => scenario.id === scenarioId)?.name ?? null
  const introTemplate = templates.find((template) => template.id === introTemplateId) ?? null
  const previewMessage = (introTemplate ? (introTemplate.messageType === 'text' ? introTemplate.messageContent : contentExcerpt(introTemplate.messageType, introTemplate.messageContent, 160)) : '') || 'はじめまして。友だち追加ありがとうございます。'

  /* 違いを比べる：左は今の入力、右は保存されている値（どちらも実データ）。違う項目だけを並べる。 */
  const resolveCandidate = (id: string | null, names: Map<string, string>, empty: string): string => {
    if (!id) return empty
    return names.get(id) ?? '（このアカウントにありません）'
  }
  const tagNames = new Map(tags.map((tag) => [tag.id, tag.name] as const))
  const scenarioNames = new Map(scenarios.map((scenario) => [scenario.id, scenario.name] as const))
  const templateNames = new Map(templates.map((template) => [template.id, template.name] as const))
  const poolNames = new Map(pools.map((pool) => [pool.id, pool.name] as const))
  const poolName = poolId ? poolNames.get(poolId) ?? '（このアカウントにありません）' : '既定のアカウントグループで振り分ける'
  const afterAdd = (tag: string | null, intro: string | null, scenario: string | null) =>
    [tag ? `タグ「${tag}」` : null, intro ? `テンプレート「${intro}」` : null, scenario ? `シナリオ「${scenario}」` : null]
      .filter(Boolean).join('＋') || '何もしない'
  const describeCoupon = (enabled?: boolean, assetId?: string | null, audience?: string) => enabled
    ? `${assetId ? couponOptions.find((item) => item.id === assetId)?.name ?? '現在選べないクーポン' : '（未選択）'} / ${audience === 'all_friends' ? 'すでに友だちの人にも' : '新しく友だちになった人だけ'}`
    : 'なし'
  const conflictRows = conflict ? [
    { label: '名前', mine: name.trim() || '（未設定）', saved: conflict.name },
    { label: 'フォルダ', mine: genre === '__new' ? newGenre.trim() || '（未設定）' : genre || '（未設定）', saved: conflict.genre ?? '（未設定）' },
    {
      label: ENTRY_DELIVERY_TITLE,
      mine: afterAdd(tagName, introTemplate?.name ?? null, scenarioName),
      saved: afterAdd(
        conflict.tagId ? resolveCandidate(conflict.tagId, tagNames, '') : null,
        conflict.introTemplateId ? conflict.introTemplateName ?? resolveCandidate(conflict.introTemplateId, templateNames, '') : null,
        conflict.scenarioId ? resolveCandidate(conflict.scenarioId, scenarioNames, '') : null,
      ),
    },
    { label: RUN_COMMON_LABEL, mine: runsCommon ? 'する' : 'しない', saved: conflict.runAccountFriendAddScenarios === false ? 'しない' : 'する' },
    { label: '行き先 URL', mine: '（未設定）', saved: conflict.redirectUrl ?? '（未設定）' },
    {
      label: '追加先',
      mine: poolName,
      saved: conflict.poolId ? poolNames.get(conflict.poolId) ?? '（このアカウントにありません）' : '既定のアカウントグループで振り分ける',
    },
    { label: 'クーポン', mine: describeCoupon(coupon.couponEnabled, coupon.couponAssetId, coupon.couponAudience), saved: describeCoupon(conflict.couponEnabled, conflict.couponAssetId, conflict.couponAudience),
      different: coupon.couponEnabled !== Boolean(conflict.couponEnabled) || (coupon.couponEnabled && (coupon.couponAssetId !== conflict.couponAssetId || coupon.couponAudience !== (conflict.couponAudience ?? 'new_friends'))) },
    { label: '公開', mine: isActive ? '公開する' : '公開しない', saved: conflict.isActive ? '公開する' : '公開しない' },
  ].filter((row) => 'different' in row ? row.different : row.mine !== row.saved) : []
  const conflictSavedAt = conflict ? formatSavedAt(conflict.updatedAt) : ''

  const conflictBand = conflict ? (
    <SaveConflictBand title={`「${conflict.refCode}」は${conflictSavedAt ? ` ${conflictSavedAt} に` : ''}「${conflict.name}」で保存されています`} description="同じ文字のまま発行はできません。文字を変えるか、違いを比べてください" onCompare={() => setShowCompare(true)} onReload={loadLatestAndContinue} />
  ) : null

  const step4 = coupon.couponEnabled ? 'トークにクーポンが届く' : introTemplate
    ? `メッセージ「${introTemplate.name}」が届く（右のスマホ）`
    : scenarioName
      ? `シナリオ「${scenarioName}」が始まる`
      : 'あいさつのメッセージが届く（右のスマホ）'
  const preview = (
    <div className={styles.side}>
      <PreviewFirst preview={<><div>
        <LinePreview title={null} accountName={selectedAccount?.name ?? '公式アカウント'} caption="登録した日 10:00">
          <LinePreviewMessage accountName={selectedAccount?.name ?? '公式アカウント'} avatar={(selectedAccount?.name ?? '公').slice(0, 1)} time="10:00">
            {previewMessage}
          </LinePreviewMessage>
        </LinePreview>
      </div></>}><CardHeader size="stacked" title="お客さまはこの順に進みます" />
      <Card variant="aside" gap="tight">
      <ol className={styles.steps}>
        <li className={styles.step}><span className={styles.stepNum} aria-hidden="true">1</span><span>QR コード・URL を開く</span></li>
        <li className={styles.step}><span className={styles.stepNum} aria-hidden="true">2</span><span>LINE で友だちになる（この経路で数える）</span></li>
        <li className={styles.step}><span className={styles.stepNum} aria-hidden="true">3</span><span>{tagName ? `タグ「${tagName}」が付く` : 'タグは付かない'}</span></li>
        <li className={styles.step}><span className={`${styles.stepNum} ${styles.stepNumNow}`} aria-hidden="true">4</span><span>{step4}</span></li>
      </ol>
      </Card>
      </PreviewFirst>
    </div>
  )

  return (
    <SaveErrorScope errors={saveErrors}><CreatePage
      hidePreviewWhenNarrow
      boardId="KMaMk"
      title="友だち追加URLを作る"
      help="友だち追加の入口を作り、どこから来たかと、追加後に行うことを決めます。"
      /* 競合の帯は板の頭の下・左右の列の上に、板いっぱいで出す（型の頭と本文の間の段）。 */
      notice={conflictBand}
      preview={preview}
      footerActions={(
        <>
          <Button href="/inflow-links">キャンセル</Button>
          {conflict ? (
            <Button variant="primary" onClick={() => setShowCompare(true)} disabled={saving}><ArrowLeftRight size={16} aria-hidden="true" />比べてから保存</Button>
          ) : (
            <Button variant="primary" onClick={() => doSave()} disabled={saving || candidatesError || candidatesLoading} missingInput={{ reason: missingInputsReason([{ label: 'リンク名', value: name }, { label: 'URLに出る識別子', value: refCode }, { label: '渡すクーポン', value: !coupon.couponEnabled || Boolean(coupon.couponAssetId) }]) ?? staleReason, onPress: () => { validateFields() } }} busy={saving} busyLabel="発行しています…">
              <Link2 size={16} aria-hidden="true" />発行して URL を受け取る
            </Button>
          )}
        </>
      )} dirty={false}
    >
      {candidatesError?<ListState kind="error" title="候補を読み込めませんでした" onRetry={()=>setCandidatesRetry(value=>value+1)}/>:null}
      {staleReason ? <Notice tone="warn" message={staleReason} /> : null}
      {saveError ? <Notice tone="danger" message={saveError} onClose={() => setSaveError(null)} /> : null}

      <Card variant="form" gap="normal" aria-labelledby="ir-new-where">
        <CardHeader size="stacked" titleId="ir-new-where" title={<>どこに置くリンクですか</>} meta={<>名前は一覧で見分けるため。お客さまには見えません</>} />
        <SettingsFormRow layout="name-folder">
          <RouteNameField id="ir-name" value={name} error={fieldErrors['ir-name']} names={['name', 'mine']}
            onChange={event => {
              setName(event.target.value)
              setFieldErrors(previous => ({ ...previous, 'ir-name': '' }))
              if (!refTouched) { setRefCode(suggestRef(event.target.value) || autoRef); setFieldErrors(previous => ({ ...previous, 'ir-ref': '' })) }
              if (saveError) setSaveError(null)
            }} placeholder="夏のInstagram投稿" />
          <div className={styles.field}>
            <Field label="フォルダ">
            <SaveErrorField names={["genre"]}><FolderSelect
              id="ir-genre"
              value={genre}
              onChange={setGenre}
              aria-label="フォルダ"
              size="full"
              colors={false}
              unfiled={{ value: '', label: '未分類' }}
              folders={[...genres.map((item) => ({ value: item.name, label: item.name })), ...(genre === '__new' && newGenre ? [{ value: '__new', label: newGenre }] : [])]}
              onCreate={async (name) => {
                // フォルダの保存は、これまでと同じリンクの発行時だけ。
                setNewGenre(name)
                return { value: name, label: name }
              }}
            /></SaveErrorField></Field>
          </div>
        </SettingsFormRow>
        <Field label="見分けるための文字（URL の最後に付く）" required note="半角英数字・_・ハイフン（1〜64文字）"><SaveErrorField names={["refCode","refTouched","ref_code","ref_touched"]}><TextField
            id="ir-ref"
            type="text"
            value={refCode}
            onChange={(event) => { setRefTouched(true); setRefCode(event.target.value); setFieldErrors((previous) => ({ ...previous, 'ir-ref': '' })); if (saveError) setSaveError(null); clearConflict() }}
            placeholder="summer-ig"
            aria-invalid={Boolean(fieldErrors['ir-ref']) || (refCode !== '' && !validRef)}
            aria-describedby={fieldErrors['ir-ref'] || (refCode !== '' && !validRef) ? 'ir-ref-error' : undefined}
          /></SaveErrorField>
{fieldErrors['ir-ref'] || (refCode !== '' && !validRef) ? <FieldError id="ir-ref-error">半角英数字・_・ハイフンで1〜64文字にしてください</FieldError> : !refTouched ? <p className={styles.cardNote}>自動で作りました。ほかと重なったら作り直して発行します。直したいときは書き換えてください。</p> : null}</Field>
        {/* 友だちの追加先は、画面上部で選んだLINEアカウント。アカウントグループがある会社だけ、振り分け先を選べる。 */}
        {pools.length > 0 ? (
          <Field label="追加先のアカウントグループ">
            <SaveErrorField names={["poolId","pool_id"]}><EntitySelect
              id="ir-pool"
              value={poolId}
              onChange={(next) => setPoolId(next)}
              aria-label="追加先のアカウントグループ"
              size="full"
              options={[
                { value: '', label: '既定のアカウントグループで振り分ける' },
                ...pools.map((pool) => ({ ...entityOptionMetadata(pool), value: pool.id, label: pool.name })),
              ]}
            /></SaveErrorField>
          </Field>
        ) : null}
      </Card>

      <Card variant="form" gap="normal" aria-labelledby="ir-new-after">
        <CardHeader size="stacked" titleId="ir-new-after" title={ENTRY_DELIVERY_TITLE} meta="名前とフォルダだけでも発行できます。届くものは、あとから詳細で足せます" />
            <SaveErrorField names={["tagId","tag_id"]}><ActionList<{ kind: string;
              id: string }>
              value={[
          ...(tagId ? [{ kind: 'tag', id: tagId }] : []), ...(introTemplateId ? [{ kind: 'template', id: introTemplateId }] : []), ...(scenarioId ? [{ kind: 'scenario', id: scenarioId }] : []),
        ]} idOf={action => action.kind} kindOf={action => action.kind === 'tag' ? '付けるタグ' : action.kind === 'template' ? '最初のメッセージ' : '始めるシナリオ'} titleOf={action => (action.kind === 'tag' ? tags : action.kind === 'template' ? templates : scenarios).find(item => item.id === action.id)?.name ?? (action.id ? missingTitle(kindStatus[action.kind as 'tag' | 'template' | 'scenario']) : '未設定')}
              onChange={next => { setTagId(next.find(action => action.kind === 'tag')?.id ?? ''); setIntroTemplateId(next.find(action => action.kind === 'template')?.id ?? ''); setScenarioId(next.find(action => action.kind === 'scenario')?.id ?? '') }}
          choices={([
                { id: 'tag' as const, label: '付けるタグ', items: tags, selected: tagId },
            { id: 'template' as const, label: '最初のメッセージ', items: templates, selected: introTemplateId },
            { id: 'scenario' as const, label: '始めるシナリオ', items: scenarios, selected: scenarioId },
          ]).filter(kind => !kind.selected).map(kind => ({ id: kind.id, label: kind.label, make: () =>({ kind: kind.id, id: '' }),
          picker:{ title: `${kind.label}を選ぶ`, kind: kind.id, accountId: selectedAccountId, items: kind.items, apply:(action, ids) =>({ ...action, id: ids[0] }) }}))}
          reorderable={false}
          renderEditor={(action, update) => <EntityKindPickerField kind={action.kind as 'tag' | 'template' | 'scenario'} label="操作の対象" accountId={selectedAccountId} value={action.id} options={action.kind === 'tag' ? tags : action.kind === 'template' ? templates : scenarios} candidatesStatus={kindStatus[action.kind as 'tag' | 'template' | 'scenario']} onRetryCandidates={() => setCandidatesRetry(value => value + 1)} onChange={id => update({ ...action, id })}
            />}
            /></SaveErrorField>
        <SaveErrorField names={['runAccountFriendAddScenarios', 'run_account_friend_add_scenarios']}><Checkbox checked={runsCommon} disabled={saving}
          onCheckedChange={(checked) => { setRunsCommon(checked); setWarning(false) }} description={RUN_COMMON_NOTE}>{RUN_COMMON_LABEL}</Checkbox></SaveErrorField>
        {warning ? <Notice tone="warn" message={NOTHING_DELIVERED_MESSAGE}
          action={<Button onClick={() => doSave(true)} disabled={saving} busy={saving}>それでも発行する</Button>} /> : null}
      </Card>

      <Card variant="form" gap="normal" aria-label="クーポン QR">
        <CouponSettings error={fieldErrors['route-coupon']} accountId={selectedAccountId} value={coupon} onChange={next => { setCoupon(next); setFieldErrors(previous => ({ ...previous, 'route-coupon': '' })) }} onOptionsLoaded={setCouponOptions} disabled={saving} />
      </Card>

      <Card variant="form" gap="normal" aria-labelledby="ir-new-url">
        <CardHeader size="stacked" titleId="ir-new-url" title={<>発行される URL</>} meta={<>発行するとすぐ QR コードと URL が出ます。あとで一覧の「…」からも出せます</>} />
        <div className={styles.urlBox}>
          <Link2 size={16} aria-hidden="true" className={styles.urlIcon} />
          <span className={styles.urlText} title={previewUrl || undefined}>{previewUrl || `例：${workerBase}/r/summer-ig`}</span>
          <span className={styles.urlNote}>{previewUrl ? '発行するとできます' : 'まだ発行されていません'}</span>
        </div>
        {!previewUrl ? (
          <p className={styles.cardNote}>上の「見分けるための文字」を決めると、発行されるURLがここに出ます。例のURLは実際には開けないので配らないでください。</p>
        ) : null}
        {/* 絵には無いが、公開オフで仕込む口は残す（URL の発行の話なのでこの段の最後に置く）。 */}
        <SaveErrorField names={["isActive","is_active"]}><ToggleField checked={isActive} onChange={setIsActive} description={isActive ? '発行すると、すぐにこのURLが使えます。' : '公開オフのまま発行すると、URLを開いても友だち追加できません。'}>発行したらすぐ使えるようにする</ToggleField></SaveErrorField>
      </Card>

      <Dialog
        open={conflict !== null && showCompare}
        title="違いを比べる"
        designNode="E14GFm"
        designWidth={680}
        designTop={185}
        confirmLabel="最新を取り込んで直す"
        confirmIcon={<RefreshCw size={16} aria-hidden="true" />}
        onConfirm={loadLatestAndContinue}
        onCancel={() => setShowCompare(false)}
      >
        <p className={styles.compareLead}>
          {conflict ? `${conflictSavedAt ? `${conflictSavedAt} に` : ''}保存された「${conflict.name}」と、いまの入力の違う項目だけ並べています。` : ''}
        </p>
        {conflictRows.length > 0 ? (
          <SaveConflictCompareTable rows={conflictRows} />
        ) : (
          <p className={styles.cardNote}>見分けるための文字のほかに、違う項目はありません。</p>
        )}
        <p className={styles.compareNote}>
          {`上書きはできません（見分けるための文字「${conflict?.refCode ?? ''}」はもう使われています）。「最新を取り込んで直す」を選ぶと、保存されている内容を入力に写します。${conflict?.redirectUrl ? '行き先 URL は写しません。' : ''}文字を変えてから発行してください。`}
        </p>
      </Dialog>
      <UnsavedLeaveDialog open={leaveTarget !== null} subject="入力した友だち追加URL" onConfirm={confirmLeave} onCancel={cancelLeave} />
      {published?.isActive === false
        ? <StoppedPublishedDialog route={published} onStarted={() => setPublished({ ...published, isActive: true })} onClose={() => router.push(createPageReturnHref('/inflow-links', published.id))} />
        : published ? <QrDialog route={published} onClose={() => router.push(createPageReturnHref('/inflow-links', published.id))} /> : null}
    </CreatePage></SaveErrorScope>
  )
}
