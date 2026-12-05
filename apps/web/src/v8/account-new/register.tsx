'use client'

import { STYLE_EXPERIENCE_SCRIPT } from '@/v8/onboarding'
import { scrollMotion } from '@/components/shared/overlay-utils'
import { canManageRole, useStaffRole } from '@/lib/staff-role'
import { readStaffIdentity } from '@/lib/staff-identity-state'
import { prepareRegistrationWelcome } from '@/lib/registration-welcome'
import { requestUnsavedAction } from '@/lib/unsaved-action'
import ReadOnlyNotice from '@/components/shared/read-only-notice'
import ListState from '@/components/shared/list-state'
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { useOnboardingAccess } from '@/components/auth-guard'
import {
  ArrowRight,
} from 'lucide-react'
import { api, ApiError, type LineAccountConnectData } from '@/lib/api'
import { ACCOUNT_STYLES, type AccountStyle } from '@line-crm/shared'
import { styleApi } from '@/lib/api/helpers/styles'
import { usePageCrumbs, usePageTitle } from '@/components/shell/page-chrome'
import { PageContent, PageFooter, PageFrame, PageHeading } from '@/components/templates/page-frame'
import { StepContent } from '@/components/templates/steps'
import { Steps } from '@/components/templates/steps'
import StepUpPrompt, { isStepUpRequired, type StepUpRequest } from '@/components/step-up-prompt'
import Button from '@/components/shared/button'
import StickyBar from '@/components/shared/sticky-bar'
import Notice from '@/components/shared/notice'
import {
  DRAFT_KEY, allV06RowsOk, channelErrors, channelLengthWarning, isDuplicateChannelError, isDuplicateChannelResponse,
  matchRegisteredAccountId, nextCursor, readDraft,
  toV06CheckRows,
  precheckAnswersAfterChange, precheckBlocked, precheckNext, PRECHECK_ORDER, PRECHECK_VERIFIED_ACK,
  type DraftState, type PrecheckAnswers, type PrecheckAt, type PrecheckKey, type StepNumber,
} from './logic'
import { notifySaved } from '@/components/shared/toast'
import { PRECHECK_PAGE_TITLE, precheckContinueReason } from './precheck'
import PrecheckFooter from './precheck-footer'
import Step1Precheck from './step1-precheck'
import Step2Connect, { connectionCardsDone, type Step2Field } from './step2-connect'
import Step4Template from './step4-template'
import RegistrationStyleDialog from './registration-style-dialog'
import RegistrationUnsavedGuard from './registration-unsaved-guard'
import Step5Completion from './step5-completion'
import RegistrationSession from './registration-session'
import { PENDING_REGISTRATION_RECEIPT, REGISTRATION_STYLE_KEY, registrationImportChoiceKey, registrationPresentationKey, registrationStorageKey, readRegistrationPresentation, rememberRegistrationPresentation, readPendingStyleRetry, savePendingStyleRetry } from './registration-storage'
import { useRegistrationImport } from './use-registration-import'
import { useRegistrationReceipt } from './use-registration-receipt'
import { ConnectionAccount, ConnectionResult } from './connection-result'
import StepReceipt, { RECEIPT_ADVANCE_MS } from './step-receipt'
import { useRegistrationStyle } from './use-registration-style'
import { useLineAdditionGate } from './use-line-addition-gate'
import styles from './register.module.css'
import { SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import { isForbidden } from '@/components/shared/api-error-message'
import { forbiddenMessageForRole } from '@/components/shared/role-forbidden-message'
import { describeActionFailure } from '@/lib/use-action-error'
import { isConflictResponse } from '@/components/shared/save-conflict'

/*
 * 事前確認の正本は LINE登録フロー改善_v01.pen。後続の手順は BEHAVIOR.md に各承認版を記す。
 * ②の小さな段は正本どおり Messaging API → Webhook の設定 → LINE Login の順。
 * 段の中身・使う口・端末の下書きなど、動きの一覧は同じ場所の BEHAVIOR.md。
 */

const V8_STEPS: ReadonlyArray<{ number: StepNumber; label: string; node: string; lead: string }> = [
  { number: 1, label: '事前確認', node: 'UoKDa', lead: 'LINE公式アカウントと2つのチャネルを用意します。接続確認が通るまで、アカウントは作られません。' },
  { number: 2, label: 'LINE接続', node: 'Fqy29', lead: 'LINE Developers の画面からコピーして貼り付けます。秘密値は保存後に画面へ表示されません。' },
  { number: 3, label: '接続確認', node: 'Lwxyh', lead: '5つの確認がすべて通ってから登録します。そのあと自分のスマホで友だち追加を試します。' },
  { number: 4, label: '使い方', node: 'X0pGdw', lead: 'いちばん近い使い方を選びます。あとから変えられます。' },
  { number: 5, label: '完了', node: 'Plmq1', lead: 'いまの友だちを引き継いでいます。終わると完了です。' },
]


type BusyAction = 'check' | 'save' | null
interface FormState {
  name: string; channelId: string; channelSecret: string; providerId: string; loginChannelId: string; loginChannelSecret: string
  lineId: string; tagIds: string[]; parentId: string; staffIds: string[]; liffId: string; importFriends: boolean
}
const emptyForm: FormState = {
  name: '', channelId: '', channelSecret: '', providerId: '', loginChannelId: '', loginChannelSecret: '',
  lineId: '', tagIds: [], parentId: '', staffIds: [], liffId: '', importFriends: true,
}

export default function AccountRegisterV8() {
  const role = useStaffRole()
  const explicitId = useSearchParams().get('resume')
  const identity = readStaffIdentity()
  const draftKey = registrationStorageKey(DRAFT_KEY, identity)
  const resumeKey = registrationStorageKey(REGISTRATION_STYLE_KEY, identity)
  usePageTitle('LINEアカウントを登録', !canManageRole(role))
  usePageCrumbs([{ label: 'ホーム', href: '/' }, { label: 'アカウント', href: '/hq' }])

  // API の接続・登録と同じくオーナー・管理者だけ。権限確認前に下書きの復元や変更処理を起動しない。
  if (!canManageRole(role)) return <PageFrame kind="wizard" boardId="p6zMkA">
    <PageHeading title="LINEアカウントを登録" />
    <PageContent layout="stats">{role === null ? <ListState kind="loading" /> : <ReadOnlyNotice>LINEアカウントの登録はオーナーか管理者ができます。オーナーか管理者に頼んでください。</ReadOnlyNotice>}</PageContent>
    <StickyBar actions={<Button variant="secondary" href="/accounts">LINEアカウントの一覧へ戻る</Button>} />
  </PageFrame>
  return <RegistrationSession key={`${draftKey ?? 'unverified'}:${explicitId ?? ''}`} resumeKey={resumeKey} explicitId={explicitId}>
    {accountId => <AccountRegistrationForm draftKey={draftKey} resumeKey={resumeKey} initialAccountId={accountId} />}
  </RegistrationSession>
}

function AccountRegistrationForm({ draftKey, resumeKey, initialAccountId }: {
  draftKey: string | null
  resumeKey: string | null
  initialAccountId: string
}) {
  const router = useRouter()
  const firstLineOnboarding = useOnboardingAccess()
  const role = useStaffRole()
  const additionalLine = useSearchParams().get('addition') === '1'
  const saveErrors = useSaveFormErrors()

  // 事前確認の回答と現在の質問。
  const [precheck, setPrecheck] = useState<PrecheckAnswers>({})
  const [precheckAt, setPrecheckAt] = useState<PrecheckAt>('q1')
  const [resumedId, setResumedId] = useState(initialAccountId)
  const [pendingStyleRetry, setPendingStyleRetry] = useState(() => readPendingStyleRetry(resumeKey, initialAccountId))
  const [currentStep, setCurrentStep] = useState<StepNumber>(initialAccountId ? 3 : 1)
  const [sub, setSub] = useState(initialAccountId ? 2 : 1)
  const [form, setForm] = useState<FormState>(emptyForm)
  const [importFriendsExplicit, setImportFriendsExplicit] = useState(false)
  const importFriendsExplicitRef = useRef(false)
  const [acks, setAcks] = useState<Record<string, boolean>>({})
  const connectionRequest = useRef({ active: true, revision: 0 })
  const [connection, setConnection] = useState<LineAccountConnectData | null>(null)
  const [busyAction, setBusyAction] = useState<BusyAction>(null)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [focusErrorRequest, setFocusErrorRequest] = useState(0)
  const [touchedFields, setTouchedFields] = useState<Partial<Record<Step2Field, boolean>>>({})
  const [error, setError] = useState('')
  const [recoveredAccountId, setRecoveredAccountId] = useState('')
  const [stepUp, setStepUp] = useState<StepUpRequest | null>(null)
  const [checkCursor, setCheckCursor] = useState(0)
  const [checkRunning, setCheckRunning] = useState(false)
  const [checkedInactiveId, setCheckedInactiveId] = useState('')
  const [draftRestored, setDraftRestored] = useState(false)
  const [draftReady, setDraftReady] = useState(false)
  const [styleDialogOpen, setStyleDialogOpen] = useState(true)
  const busyLock = useRef(false)
  const stepPanelRef = useRef<HTMLDivElement>(null)
  const scrollToRevealedQuestion = useRef(false)
  const pageTitle = currentStep === 1 ? PRECHECK_PAGE_TITLE : currentStep <= 3 ? 'LINEとつなぐ' : currentStep === 5 ? '登録が完了しました' : 'LINEアカウントを登録'
  usePageTitle(pageTitle)

  useEffect(() => {
    const request = connectionRequest.current
    request.active = true
    return () => { request.active = false }
  }, [])

  const connectionRequestIsCurrent = (revision: number) =>
    connectionRequest.current.active && connectionRequest.current.revision === revision
  const connectionRevision = connectionRequest.current.revision

  const checkRows = toV06CheckRows(connection, { running: checkRunning, cursor: checkCursor })
  const rowsOk = allV06RowsOk(checkRows)
  const connectionDone = connectionCardsDone(form, acks)
  const missingInputs = connectionDone.filter(done => !done).length
  // 「公式アカウントをこれから作る人」は Q1=いいえ の人。
  const accountMethod: 'existing' | 'new' = precheck.q1 === 'no' ? 'new' : 'existing'
  // 回答を保存した時点で次の質問（または「知っておくこと」）を下に出す。
  // 前の質問の答えを変えたら、その下の質問は選び直しになる。
  const answerPrecheck = (key: PrecheckKey, value: string) => {
    if (precheck[key] === value && key !== precheckAt) {
      // 同じ答えを再選択したときは下の質問を保ち、引き継ぎの選択だけ同期する。
      if (key === 'q2' && !importFriendsExplicitRef.current) setForm(previous => ({ ...previous, importFriends: value === 'yes' }))
      return
    }
    const earlier = key !== precheckAt
    const answers = earlier ? precheckAnswersAfterChange(precheck, key, value) : { ...precheck, [key]: value } as PrecheckAnswers
    const nextAcks = earlier && PRECHECK_ORDER.indexOf(key) <= PRECHECK_ORDER.indexOf('q2') ? { ...acks, [PRECHECK_VERIFIED_ACK]: false } : acks
    setPrecheck(answers)
    if (nextAcks !== acks) setAcks(nextAcks)
    if (key === 'q2' && !importFriendsExplicitRef.current) setForm(previous => ({ ...previous, importFriends: value === 'yes' }))
    setError('')
    if (precheckBlocked(key, answers, nextAcks)) { setPrecheckAt(key); return }
    const next = precheckNext(key, answers) ?? key
    scrollToRevealedQuestion.current = next !== precheckAt
    setPrecheckAt(next)
  }
  const createdId = connection?.id ?? resumedId
  const presentationKey = registrationPresentationKey(resumeKey, createdId)
  const waitingForReceipt = currentStep === 3 && sub === 2
  const { status: receiptStatus, account: resumedAccount, verified: verifiedReceipt, retry: retryReceipt } = useRegistrationReceipt(createdId, waitingForReceipt)
  const registrationStyle = useRegistrationStyle(createdId, currentStep >= 4, presentationKey)
  const completionAccount = connection ?? (resumedAccount ? {
    displayName: resumedAccount.displayName ?? resumedAccount.name,
    basicId: resumedAccount.basicId ?? null,
    followerImport: { capability: 'unknown' as const, phase: 'not_started' as const },
    remainingActions: [],
  } : null)
  const [savedImportChoice, setSavedImportChoice] = useState<boolean>()
  const { importState, importRunning, importFriends, importRequestError, importRefreshing, idleSeconds, handover, refreshImport, startImport, importStarting } =
    useRegistrationImport(createdId, currentStep === 5, connection?.followerImport.phase, resumedId ? savedImportChoice : form.importFriends, Boolean(resumedId))
  const startHandover = async () => {
    if (!await startImport()) return
    setSavedImportChoice(true)
    setForm(previous => ({ ...previous, importFriends: true }))
    try {
      const key = registrationImportChoiceKey(resumeKey, createdId)
      if (key) localStorage.setItem(key, 'true')
    } catch { /* サーバーに記録された引き継ぎを続ける。 */ }
  }
  const templateKey = registrationStyle.choice
  const showStyleDialog = (open: boolean) => {
    setStyleDialogOpen(open)
    rememberRegistrationPresentation(presentationKey, { styleOpen: open })
  }
  const finishStyle = async () => {
    const succeeded = await registrationStyle.save()
    if (succeeded) { setStyleDialogOpen(false); setCurrentStep(5); setSub(1) }
  }

  const basicId = connection?.basicId ?? resumedAccount?.basicId ?? ''
  const accountDisplayName = connection?.displayName ?? resumedAccount?.displayName ?? resumedAccount?.name ?? form.name
  const shownStep = V8_STEPS[currentStep - 1]
  const currentProgressStep = currentStep === 3 ? '2' : String(currentStep)
  const earlierSteps = firstLineOnboarding
    ? [{ key: 'price', label: '料金', state: 'done' as const }, { key: 'card', label: 'カード登録', state: 'done' as const }]
    : additionalLine ? [{ key: 'additional-price', label: '追加料金', state: 'done' as const }] : []

  const verifyingResume = Boolean(resumedId) && receiptStatus === 'loading'
  const checkingPayment = receiptStatus === 'inactive' && checkedInactiveId !== createdId
  const checkingStyle = Boolean(resumedId) && currentStep === 4 && !registrationStyle.error
    && (registrationStyle.version === null || registrationStyle.selected)
  const additionGate = useLineAdditionGate(!initialAccountId)
  const waitingForRegistration = verifyingResume || checkingPayment || !draftReady || checkingStyle || additionGate !== 'open'
  const headingReady = currentStep !== 5 || Boolean(completionAccount)
  const checkingConnection = currentStep === 3 && sub === 1 && checkRunning
  useEffect(() => {
    if (!headingReady || waitingForRegistration) return
    const heading = stepPanelRef.current?.querySelector<HTMLElement>('[data-step-heading]')
    if (currentStep === 1 && scrollToRevealedQuestion.current) {
      scrollToRevealedQuestion.current = false
      heading?.focus({ preventScroll: true })
      heading?.scrollIntoView?.({ block: 'nearest', behavior: scrollMotion() })
    } else {
      heading?.focus()
    }
  }, [currentStep, sub, precheckAt, headingReady, waitingForRegistration, checkingConnection])
  useEffect(() => {
    if (!Object.keys(fieldErrors).length) return
    const invalid = stepPanelRef.current?.querySelector<HTMLInputElement>('[aria-invalid="true"]')
    invalid?.focus()
    invalid?.scrollIntoView?.({ block: 'center', behavior: scrollMotion() })
  // 入力やblurではなく、送信失敗の要求ごとに一度だけ焦点を移す。
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusErrorRequest])

  // 本人の手順と入力を復元する。秘密値と接続確認の結果は保存しない。
  useEffect(() => {
    const draft = (() => { try { return draftKey ? readDraft(window.localStorage, draftKey) : null } catch (saveFailure) {
      saveErrors.capture(saveFailure)
      return null } })()
    setDraftReady(true)
    if (!draft || initialAccountId) return
    setPrecheck(draft.precheck)
    setPrecheckAt(draft.precheckAt)
    setAcks(draft.acks ?? {})
    setCurrentStep(draft.step <= 2 ? draft.step : 2)
    setSub(draft.step === 2 ? Math.min(draft.sub, 4) : 1)
    if (draft.step === 1) setDraftRestored(true)
    if (draft.step === 3 && /^\d+$/.test(draft.channelId)) {
      const revision = connectionRequest.current.revision
      void Promise.resolve().then(() => api.lineAccounts.registrationResume(draft.channelId)).then(response => {
        if (response.success && connectionRequestIsCurrent(revision)) { setCurrentStep(3); setResumedId(response.data.accountId); setSub(2) }
      }).catch(() => { /* 接続確認の画面から入力を続けられる。 */ })
    }
    importFriendsExplicitRef.current = draft.importFriendsExplicit === true
    setImportFriendsExplicit(importFriendsExplicitRef.current)
    setForm((current) => ({
      ...current, name: draft.name, channelId: draft.channelId, providerId: draft.providerId, loginChannelId: draft.loginChannelId, lineId: draft.lineId,
      tagIds: draft.tagIds, parentId: draft.parentId, staffIds: draft.staffIds, liffId: draft.liffId, importFriends: draft.importFriends,
    }))
  }, [draftKey, initialAccountId, saveErrors])

  const draftJson = useMemo(() => JSON.stringify({
    step: currentStep, sub, connectionStepsVersion: 4, accountMethod, precheck, precheckAt, acks,
    name: form.name, channelId: form.channelId, providerId: form.providerId, loginChannelId: form.loginChannelId,
    lineId: form.lineId, tagIds: form.tagIds, parentId: form.parentId, staffIds: form.staffIds, liffId: form.liffId,
    importFriends: form.importFriends, importFriendsExplicit,
  } satisfies DraftState), [currentStep, sub, accountMethod, precheck, precheckAt, acks, form, importFriendsExplicit])

  // 変わるたびに端末の下書きを残す（秘密値は除く）。登録が終わったら消す。
  useEffect(() => {
    if (!draftReady || !draftKey) return
    if (createdId) {
      try {
        const saved = readDraft(window.localStorage, draftKey)
        if (connection?.id || (resumedAccount?.channelId && saved?.channelId === resumedAccount.channelId)) {
          window.localStorage.removeItem(draftKey)
        }
      } catch (saveFailure) {
        saveErrors.capture(saveFailure) /* 消せなくても登録は続ける。 */ }
      return
    }
    try { window.localStorage.setItem(draftKey, draftJson) } catch (saveFailure) {
      saveErrors.capture(saveFailure) /* 書けなくても入力は続ける。 */ }
  }, [draftReady, draftKey, createdId, resumedAccount?.channelId, connection?.id, draftJson, saveErrors])

  const saveAndClose = () => {
    try {
      if (createdId) {
        if (!resumeKey) throw new Error('registration resume unavailable')
        sessionStorage.setItem(resumeKey, PENDING_REGISTRATION_RECEIPT + createdId)
      } else {
        if (!draftKey) throw new Error('draft unavailable')
        localStorage.setItem(draftKey, draftJson)
      }
    } catch (saveFailure) {
      saveErrors.capture(saveFailure)
      setError('下書きを保存できませんでした。もう一度お試しください。')
      return
    }
    setError('')
    requestUnsavedAction(() => {
      notifySaved()
      router.push(firstLineOnboarding ? '/hq/onboarding/line' : '/hq')
    })
  }

  /* ③-1：応答が返ったあと、5行を1行ずつ送る。止まった行（error）が出たらそこで終わる。 */
  useEffect(() => {
    if (!checkRunning || !connection) return
    const rows = toV06CheckRows(connection, { running: true, cursor: checkCursor })
    const next = nextCursor(rows, checkCursor)
    if (next === null) { setCheckRunning(false); return }
    const timer = setTimeout(() => setCheckCursor(next), 420)
    return () => clearTimeout(timer)
  }, [checkRunning, connection, checkCursor])

  useEffect(() => {
    if (!createdId) return
    const choiceKey = registrationImportChoiceKey(resumeKey, createdId)
    try {
      const choice = choiceKey ? localStorage.getItem(choiceKey) : null
      setSavedImportChoice(choice === null ? undefined : choice === 'true')
    } catch { setSavedImportChoice(undefined) }
    const presentation = readRegistrationPresentation(presentationKey)
    setStyleDialogOpen(presentation.styleOpen !== false)
  }, [createdId, resumeKey, presentationKey])

  useEffect(() => {
    if (receiptStatus !== 'inactive' || !createdId) return
    let active = true
    void api.musuboLineAddition.get({ accountId: createdId }).then(response => {
      const addition = response.success ? response.data.addition : null
      if (active && addition?.lineAccountId === createdId && (addition.status === 'awaiting_payment' || addition.status === 'paid')) {
        router.replace(`/hq/billing/line-addition?${new URLSearchParams({ accountId: createdId })}`)
      } else if (active) setCheckedInactiveId(createdId)
    }).catch(() => { if (active) setCheckedInactiveId(createdId) })
    return () => { active = false }
  }, [receiptStatus, createdId, router])

  const advanceFromReceipt = useCallback(() => {
    if (!waitingForReceipt || receiptStatus !== 'confirmed' || pendingStyleRetry) return
    try { if (resumeKey) sessionStorage.setItem(resumeKey, createdId) } catch { /* 登録は続けられる。 */ }
    setCurrentStep(4)
    setSub(1)
  }, [createdId, receiptStatus, resumeKey, waitingForReceipt, pendingStyleRetry])

  useEffect(() => {
    if (!waitingForReceipt || !verifiedReceipt || !createdId) return
    try {
      if (resumeKey && sessionStorage.getItem(resumeKey) !== createdId) {
        sessionStorage.setItem(resumeKey, PENDING_REGISTRATION_RECEIPT + createdId)
      }
    } catch { /* 登録は続けられる。 */ }
    if (receiptStatus !== 'confirmed') return
    let previouslyConfirmed = false
    try { previouslyConfirmed = Boolean(resumeKey && sessionStorage.getItem(resumeKey) === createdId) } catch { /* 受信の結果を表示する。 */ }
    const timer = setTimeout(advanceFromReceipt, previouslyConfirmed ? 0 : RECEIPT_ADVANCE_MS)
    return () => clearTimeout(timer)
  }, [advanceFromReceipt, createdId, receiptStatus, resumeKey, verifiedReceipt, waitingForReceipt])

  useEffect(() => {
    if (currentStep === 4 && registrationStyle.selected) {
      setStyleDialogOpen(false)
      setCurrentStep(5)
    }
  }, [currentStep, registrationStyle.selected])

  const update = (key: keyof FormState, value: string | string[] | boolean) => {
    if (key === 'importFriends') { importFriendsExplicitRef.current = true; setImportFriendsExplicit(true) }
    if (key === 'channelId' && value !== form.channelId && (acks.webhookUrlPasted || acks.webhookUse || acks.webhookRedelivery || acks.webhookErrorStats)) {
      setAcks(previous => ({ ...previous, webhookUrlPasted: false, webhookUse: false, webhookRedelivery: false, webhookErrorStats: false }))
    }
    if ((key === 'loginChannelId' || key === 'providerId') && value !== form[key] && (acks.addFriendLink || acks.published)) {
      setAcks(previous => ({ ...previous, addFriendLink: false, published: false }))
    }
    setForm((current) => ({ ...current, [key]: value } as FormState))
    setFieldErrors((current) => {
      const next = { ...current }
      if (key === 'channelId' || key === 'channelSecret' || key === 'providerId' || key === 'loginChannelId' || key === 'loginChannelSecret') {
        const values = { ...form, [key]: value } as FormState
        const fieldError = channelErrors(values)[key]
        if (fieldError && (Boolean(value) || touchedFields[key])) next[key] = fieldError
        else delete next[key]
        if (key === 'channelId' && touchedFields.loginChannelId) {
          const loginError = channelErrors(values).loginChannelId
          if (loginError) next.loginChannelId = loginError
          else delete next.loginChannelId
        }
      } else delete next[key]
      return next
    })
    if (key === 'channelId' || key === 'channelSecret' || key === 'providerId' || key === 'loginChannelId' || key === 'loginChannelSecret') {
      connectionRequest.current.revision += 1
      setStepUp(null)
      setConnection(null)
      setCheckCursor(0)
      setCheckRunning(false)
    }
    setError('')
    setRecoveredAccountId('')
  }

  const advanceConnectionCard = (checks: Record<string, boolean>) => {
    if (currentStep !== 2 || !connectionCardsDone(form, checks)[sub - 1]) return
    const next = connectionCardsDone(form, checks).findIndex(done => !done)
    // 完了した4つ目のカードは開いたまま確認できる。
    if (next >= 0) setSub(next + 1)
  }

  const validateChannelField = (key: Step2Field, advance?: boolean) => {
    setTouchedFields((current) => ({ ...current, [key]: true }))
    const errors = channelErrors(form)
    const activeFields: Step2Field[] = sub === 1 ? ['channelId', 'channelSecret']
      : sub === 2 ? ['providerId'] : ['loginChannelId', 'loginChannelSecret']
    const activeErrors = activeFields.filter(field => errors[field])
    const fieldError = errors[key]
    if (advance === true && activeErrors.length) {
      setFieldErrors(current => ({ ...current, ...Object.fromEntries(activeErrors.map(field => [field, errors[field]])) }))
      setFocusErrorRequest(value => value + 1)
      return
    }
    setFieldErrors((current) => {
      const next = { ...current }
      if (fieldError) next[key] = fieldError
      else delete next[key]
      return next
    })
    if (!fieldError && advance !== false && (advance || !channelLengthWarning(key, form[key]))) advanceConnectionCard(acks)
  }

  const toggleAck = (key: string, next: boolean) => {
    const checked = { ...acks, [key]: next }
    setAcks(checked)
    setFieldErrors(current => {
      if (!current[key]) return current
      const errors = { ...current }
      delete errors[key]
      return errors
    })
    if (next) advanceConnectionCard(checked)
    setError('')
  }

  const acknowledgePrecheck = (key: string, next: boolean) => {
    toggleAck(key, next)
    if (key !== PRECHECK_VERIFIED_ACK || precheck.q2 !== 'yes') return
    if (!next) {
      setPrecheck(precheckAnswersAfterChange(precheck, 'q2', 'yes'))
      setPrecheckAt('q2')
    } else if (precheckAt === 'q2') {
      scrollToRevealedQuestion.current = true
      setPrecheckAt(precheckNext('q2', precheck) ?? 'q2')
    }
  }

  const input = () => ({
    name: form.name.trim() || undefined,
    channelId: form.channelId.trim(),
    channelSecret: form.channelSecret,
    loginChannelId: form.loginChannelId.trim(),
    loginChannelSecret: form.loginChannelSecret,
    importFriends: form.importFriends && connection?.followerImport.capability !== 'unavailable',
    tagIds: form.tagIds, staffIds: form.staffIds, parentLineAccountId: form.parentId || null,
    ...(form.liffId.trim() ? { liffId: form.liffId.trim() } : {}),
  })

  /* 同じチャネルIDで登録済みの行がないか照合する。取得できないときは未保存と断定せず null を返す。 */
  const findRegisteredAccountId = async (channelId: string): Promise<string | null> => {
    try {
      const list = await api.lineAccounts.list()
      if (!list.success) return null
      return matchRegisteredAccountId(list.data, channelId)
    } catch (saveFailure) {
      saveErrors.capture(saveFailure)
      return null
    }
  }

  const resumeExisting = async (channelId: string, revision: number) => {
    const result = await api.lineAccounts.registrationResume(channelId.trim()).catch(() => null)
    if (!result?.success || !connectionRequestIsCurrent(revision)) return false
    setConnection(null)
    setResumedId(result.data.accountId)
    setForm(current => ({ ...current, channelSecret: '', loginChannelSecret: '' }))
    setCurrentStep(3)
    setSub(2)
    return true
  }

  const recoverDuplicate = async (revision: number) => {
    if (await resumeExisting(form.channelId, revision)) return
    const recovered = await findRegisteredAccountId(form.channelId)
    if (!connectionRequestIsCurrent(revision)) return
    if (recovered) setRecoveredAccountId(recovered)
    setFieldErrors(current => ({ ...current, channelId: 'このチャネルIDは登録済みです。' }))
    setCurrentStep(2)
    setSub(1)
    setError('このチャネルIDは登録済みです。登録済みのアカウントを開いて確認してください。')
  }

  const rememberCreatedAccount = (id: string) => {
    const choiceKey = registrationImportChoiceKey(resumeKey, id)
    try {
      if (choiceKey) localStorage.setItem(choiceKey, String(form.importFriends))
      if (resumeKey && id) sessionStorage.setItem(resumeKey, PENDING_REGISTRATION_RECEIPT + id)
    } catch { /* 登録は続けられる。 */ }
  }

  const retryStyleInitialization = async () => {
    if (!pendingStyleRetry || busyLock.current) return
    busyLock.current = true
    setBusyAction('save')
    setError('')
    const finish = () => {
      savePendingStyleRetry(resumeKey, null)
      setPendingStyleRetry(null)
    }
    try {
      await styleApi.retryRegistrationInitialization(pendingStyleRetry.accountId, pendingStyleRetry.style)
      finish()
    } catch (caught) {
      if (isConflictResponse(caught)) {
        try {
          const current = await styleApi.get(pendingStyleRetry.accountId, true)
          if (current.success && current.data.version > 0 && (pendingStyleRetry.style === null
            ? (current.data.shouldPromptStyleSelection === true || current.data.styleSelected === true)
            : current.data.styleSelected && current.data.style === pendingStyleRetry.style)) {
            finish()
            return
          }
        } catch { /* 確認できない時は成功と決めつけず、案内を残す。 */ }
      }
      setError(describeActionFailure(caught, '初期設定の保存'))
    } finally { busyLock.current = false; setBusyAction(null) }
  }

  const goToBilling = (id?: string) => {
    connectionRequest.current.active = false
    if (id) rememberCreatedAccount(id)
    setForm(current => ({ ...current, channelSecret: '', loginChannelSecret: '' }))
    router.push(id ? `/hq/billing/line-addition?${new URLSearchParams({ accountId: id })}` : '/hq/billing/line-addition')
  }

  // ③-1「接続を確かめる」：4項目でLINEへ問い合わせ、5行を1行ずつ送る。
  const runCheck = async () => {
    const revision = connectionRevision
    if (!connectionRequestIsCurrent(revision)) return
    const nextErrors = channelErrors(form)
    if (Object.keys(nextErrors).length > 0) {
      setFieldErrors((current) => ({ ...current, ...nextErrors }))
      setFocusErrorRequest(n => n + 1)
      setCurrentStep(2)
      setSub(nextErrors.channelId || nextErrors.channelSecret ? 1 : nextErrors.providerId ? 2 : 4)
      setError('')
      return
    }
    if (busyLock.current) return
    busyLock.current = true
    setBusyAction('check')
    setConnection(null)
    setCheckCursor(0)
    setCheckRunning(true)
    setError('')
    try {
      const response = await api.lineAccounts.connectCheck(input())
      if (!connectionRequestIsCurrent(revision)) return
      if (!response.success) {
        setCheckRunning(false)
        if (isDuplicateChannelError(response.error)) await recoverDuplicate(revision)
        else setError(response.error)
        return
      }
      if (response.data.additionState === 'pending_payment'
        || response.data.additionState === 'pending_reconciliation') {
        goToBilling(response.data.id)
        return
      }
      setConnection(response.data)
      if (response.data.basicId) setForm((current) => ({ ...current, lineId: response.data.basicId ?? current.lineId }))
      // 止まった行は③の一覧が赤で示し、下の帯が「どこを直すか」を言う。同じ文を重ねない。
    } catch (saveFailure) {
      if (!connectionRequestIsCurrent(revision)) return
      setCheckRunning(false)
      if (isDuplicateChannelResponse(saveFailure)) {
        await recoverDuplicate(revision)
        return
      }
      const fieldFailure = saveErrors.capture(saveFailure)
      /* 「時間をおいて」の一文に畳むと、権限不足の人が待ち続け、混み合いの人が連打する。
         403・404・429・入力の直しは原因どおりに言い分ける（共通の describeActionFailure）。
         登録・接続確認はオーナーと管理者が行える。403 のみ役割別案内へ差し替える。 */
      if (!fieldFailure) {
        setError(isForbidden(saveFailure)
          ? forbiddenMessageForRole(role, 'store', { error: saveFailure })
          : describeActionFailure(saveFailure, '接続の確認'))
      }
    } finally {
      busyLock.current = false
      setBusyAction(null)
    }
  }

  const save = async (stepUpToken?: string) => {
    const revision = connectionRevision
    if (!connectionRequestIsCurrent(revision)) return
    if (!rowsOk || busyLock.current) {
      setError('5つの確認がすべて通ってから登録してください。')
      return
    }
    busyLock.current = true
    setBusyAction('save')
    setError('')
    setRecoveredAccountId('')
    try {
      const response = await api.lineAccounts.connect(input(), stepUpToken)
      if (!connectionRequest.current.active) return
      if (!response.success) {
        if ('code' in response && response.code === 'MUSUBO_ADDITION_PENDING_RECONCILIATION') {
          goToBilling(response.data.accountId)
        } else if (isDuplicateChannelError(response.error)) await recoverDuplicate(revision)
        else if (connectionRequestIsCurrent(revision)) setError(response.error)
        return
      }
      if (response.data.additionState === 'pending_payment' || response.data.additionState === 'pending_reconciliation') {
        goToBilling(response.data.id)
        return
      }
      connectionRequest.current.active = false
      setConnection(response.data)
      setForm((current) => ({ ...current, channelSecret: '', loginChannelSecret: '' }))
      if (response.data.id) rememberCreatedAccount(response.data.id)
      // v07：登録できたら③の2つめ（友だち追加のためし）へ進む。
      setCurrentStep(3)
      setSub(2)
    } catch (caught) {
      if (!connectionRequest.current.active) return
      if (caught instanceof ApiError && caught.code === 'style_save_failed' && caught.data && typeof caught.data === 'object') {
        const data = caught.data as { accountId?: unknown; style?: unknown }
        if (typeof data.accountId === 'string' && data.accountId && (data.style === null || ACCOUNT_STYLES.includes(data.style as AccountStyle))) {
          const pending = { accountId: data.accountId, style: data.style as AccountStyle | null }
          savePendingStyleRetry(resumeKey, pending)
          setPendingStyleRetry(pending)
          rememberCreatedAccount(data.accountId)
          setResumedId(data.accountId)
          setForm(current => ({ ...current, channelSecret: '', loginChannelSecret: '' }))
          setCurrentStep(3); setSub(2)
          return
        }
      }
      const fieldFailure = connectionRequestIsCurrent(revision) && saveErrors.capture(caught)
      // 料金を確認したLINEの追加接続で本人確認を求められたときだけ再試行する。
      if (!stepUpToken && isStepUpRequired(caught)) {
        if (connectionRequestIsCurrent(revision)) setStepUp({ purpose: 'line_account.connect', action: 'LINEの接続を登録する', retry: save })
        return
      }
      if (isDuplicateChannelResponse(caught)) {
        await recoverDuplicate(revision)
        return
      }
      // 応答のない保存も、本人の途中登録を照合して続ける。
      if (await resumeExisting(form.channelId, revision)) return
      const recovered = await findRegisteredAccountId(form.channelId)
      if (!connectionRequest.current.active) return
      if (recovered) {
        setRecoveredAccountId(recovered)
        if (!fieldFailure) setError('保存は終わっている可能性があります。登録済みのアカウントを開いて確認してください。')
        return
      }
      if (!fieldFailure && connectionRequestIsCurrent(revision)) setError('登録できませんでした。時間をおいて、もう一度お試しください。')
    } finally {
      busyLock.current = false
      setBusyAction(null)
    }
  }

  const moveNext = () => {
    setError('')
    if (currentStep === 1) {
      // 質問間は回答時に進む。ここでの「次へ」はチェック結果から②への一度だけ。
      if (precheckAt !== 'done') return
      setCurrentStep(2)
      setSub(1)
      return
    }
    if (currentStep === 3 && sub === 1 && rowsOk) void save()
    // ④の保存はポップアップ内の操作から行う。
  }

  const beginConnectionCheck = () => {
    if (missingInputs > 0 || busyAction || checkRunning) return
    setCurrentStep(3)
    setSub(1)
    void runCheck()
  }

  const moveBack = () => {
    setError('')
    if (currentStep === 3 && sub === 1) { setCurrentStep(2); setSub(4) }
    if (currentStep === 2) { setCurrentStep(1); setSub(1) }
  }

  const openConnectionInput = (step: number, errors?: Record<string, string>) => {
    if (busyAction || checkRunning) return
    setError('')
    if (errors) {
      setError('入力した情報を確認してください。')
      setFieldErrors(current => ({ ...current, ...errors }))
    }
    setCurrentStep(2)
    setSub(step)
  }

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    moveNext()
  }

  const busy = Boolean(busyAction) || registrationStyle.busy
  // 登録したあとは戻らない（③の2つめから先）。
  const missingConnectionReason = currentStep !== 2 || !missingInputs ? null
    : Object.keys(fieldErrors).length > 0 ? `入力${sub}を確認してください` : `あと${missingInputs}つ入力すると押せます`

  if (waitingForRegistration) {
    return <PageFrame kind="wizard" boardId={shownStep.node}>
      <PageHeading title="LINEアカウントを登録" />
      <PageContent layout="stats"><ListState kind="loading" title="登録の状態を確認しています" /></PageContent>
    </PageFrame>
  }
  if (receiptStatus === 'closed' || receiptStatus === 'inactive') {
    return <PageFrame kind="wizard" boardId={shownStep.node}>
      <PageHeading title="LINEアカウントを登録" />
      <PageContent layout="stats"><ListState kind="error" title="登録を再開できませんでした"
        description="アカウントの状態が変わったため、LINEアカウントの一覧で確認してください。" /></PageContent>
      <StickyBar actions={<Button href="/accounts" onClick={() => {
        try {
          if (resumeKey && [createdId, `receipt:${createdId}`].includes(sessionStorage.getItem(resumeKey) ?? '')) sessionStorage.removeItem(resumeKey)
        } catch { /* 一覧に進める。 */ }
      }}>アカウント一覧へ</Button>} />
    </PageFrame>
  }

  return (
    <SaveErrorScope errors={saveErrors}><PageFrame kind="wizard" boardId={shownStep.node} hasFooter>
      <PageHeading
        title={pageTitle}
        help={currentStep === 1 ? undefined : shownStep.lead}
        /* ★承認済み v07 p6zMkA〜Plmq1：手順は題と説明の下の行・左寄せ（板の頭 KPoLr のあと、中身の先頭 t0FvCX）。共通の決まり Fa8ED と同じ。 */
        steps={(
          <Steps
            label="登録の進捗"
            /* v07はアカウントを③で作るので、作ったあとも⑤へ飛ばさない。 */
            currentKey={currentProgressStep}
            steps={[...earlierSteps, ...V8_STEPS.filter(step => step.number !== 3).map((step) => ({
              key: String(step.number),
              label: step.label,
              state: Number(currentProgressStep) > step.number ? 'done' as const : 'todo' as const,
              /* 登録完了までは、済んだ段を押すと入力値を保ったまま戻れる。登録完了後は戻さない。 */
              onSelect: !createdId && !busy && !checkRunning && Number(currentProgressStep) > step.number ? () => { setCurrentStep(step.number); setSub(1) } : undefined,
            }))]}
          />
        )}
      />
      <form id="account-registration" className={styles.body} data-template-region="body" data-precheck-page={currentStep === 1 || undefined} onSubmit={submit} noValidate aria-busy={busy || undefined}>
        <StepContent elementRef={stepPanelRef} step={currentStep * 10 + sub}>
          {pendingStyleRetry ? (
            <Notice tone="warn" role="alert" heading="初期設定を保存できませんでした" action={<Button onClick={() => void retryStyleInitialization()} disabled={Boolean(busyAction)}>もう一度保存する</Button>}>
              {error || 'アカウントは登録されています。選んだスタイルを保ったまま、初期設定を保存し直します。'}
            </Notice>
          ) : recoveredAccountId ? (
            <Notice
              tone="warn"
              message={error || '保存は終わっている可能性があります。登録済みのアカウントを開いて確認してください。'}
              action={<Button href={`/accounts/detail?id=${encodeURIComponent(recoveredAccountId)}`}>登録済みのアカウントを開く</Button>}
              onClose={() => { setError(''); setRecoveredAccountId('') }}
            />
          ) : error ? (
            <Notice tone="danger" message={error} onClose={() => setError('')} />
          ) : null}
          {currentStep === 1 && (
            <Step1Precheck
              draftRestored={draftRestored}
              onCloseDraftNotice={() => setDraftRestored(false)}
              precheckAt={precheckAt}
              precheck={precheck}
              onAnswer={answerPrecheck}
              acks={acks}
              onToggleAck={acknowledgePrecheck}
            />
          )}

          {(currentStep === 2 || (currentStep === 3 && sub === 1)) && <Step2Connect
            sub={currentStep === 2 ? sub : 5}
            values={form}
            fieldErrors={fieldErrors}
            touchedFields={touchedFields}
            acks={acks}
            usesOtherTool={precheck.q4 === 'yes'}
            onUpdate={update}
            onBackTo={openConnectionInput}
            onValidateField={validateChannelField}
            onToggleAck={toggleAck}
            result={currentStep === 3 ? <ConnectionResult rows={checkRows} connection={connection} checking={checkRunning}
              passed={rowsOk} onReview={openConnectionInput} /> : null}
            account={currentStep === 3 && rowsOk && connection ? <ConnectionAccount connection={connection}
              importFriends={form.importFriends} onChangeImport={value => update('importFriends', value)} /> : null}
          />}

          {waitingForReceipt && createdId && (
            <StepReceipt key={createdId} status={receiptStatus} name={accountDisplayName} basicId={basicId} onRetry={retryReceipt} />
          )}

          {currentStep === 4 && (
            <>
              {registrationStyle.error ? <ListState kind="error" title="使い方を確認・保存できませんでした" error={registrationStyle.error} onRetry={registrationStyle.reload} /> : null}
              <Step4Template templateKey={templateKey} onOpen={() => showStyleDialog(true)} />
              <RegistrationStyleDialog
                accountName={accountDisplayName.trim()}
                presentationKey={presentationKey}
                open={styleDialogOpen && registrationStyle.version !== null}
                choice={templateKey}
                busy={registrationStyle.busy}
                ready={registrationStyle.version !== null}
                error={registrationStyle.error}
                onChoose={(key) => { registrationStyle.setChoice(key); rememberRegistrationPresentation(presentationKey, { choice: key }); setError('') }}
                onSave={finishStyle}
                onClose={() => showStyleDialog(false)}
              />
            </>
          )}

          {currentStep === 5 && (completionAccount
            ? <Step5Completion connection={completionAccount} accountName={accountDisplayName} createdId={createdId} importRunning={importRunning} importFriends={importFriends} importState={importState} handover={handover} idleSeconds={idleSeconds} requestError={importRequestError} onRefresh={() => void refreshImport()} refreshing={importRefreshing}
              showImport={precheck.q2 === 'yes' || importFriends || importRunning}
              onStart={() => void startHandover()} starting={importStarting}
              styleLabel={templateKey ? STYLE_EXPERIENCE_SCRIPT.styles[templateKey].label : undefined} />
            : <ListState kind="loading" title="登録の状態を確認しています" />)}


        </StepContent>
      </form>
      {currentStep === 1
        ? <PrecheckFooter reason={precheckContinueReason(precheckAt, precheck)} onSaveAndClose={saveAndClose} />
        : waitingForReceipt ? <PageFooter shadowInset
            leadAction={receiptStatus !== 'confirmed' ? <Button type="button" onClick={saveAndClose}>保存して閉じる</Button> : undefined}
            actions={receiptStatus === 'confirmed' ? <Button type="button" variant="primary" onClick={advanceFromReceipt} disabled={Boolean(pendingStyleRetry)} disabledReason={pendingStyleRetry ? '上の「もう一度保存する」を先に押してください' : undefined}>使い方へ進む<ArrowRight size={16} aria-hidden="true" /></Button> : undefined}
          />
        : <PageFooter shadowInset status={missingConnectionReason
          ? <span id="account-connect-disabled-reason">{missingConnectionReason}</span>
          : checkRunning ? '10秒ほどかかります' : currentStep === 3 && !rowsOk ? 'まだ登録されていません' : undefined}
          leadAction={currentStep <= 3 ? <Button type="button" onClick={saveAndClose} disabled={busy || checkRunning}>保存して閉じる</Button> : undefined}
          actions={currentStep === 5 ? <Button href="/hq" variant="primary" onClick={event => {
              if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
              try { if (resumeKey) sessionStorage.removeItem(resumeKey) } catch { /* 画面は移動できる。 */ }
              prepareRegistrationWelcome()
            }}>管理画面を開く</Button>
          : currentStep === 4 ? <Button type="button" onClick={() => showStyleDialog(true)} disabled={busy}>スタイルを選択する</Button>
            : <>
              <Button type="button" disabled={busy || checkRunning} onClick={moveBack}>戻る</Button>
              {currentStep === 2
                ? <Button type="button" variant="primary" disabled={busy || missingInputs > 0}
                  aria-describedby={missingConnectionReason ? 'account-connect-disabled-reason' : undefined}
                  onClick={beginConnectionCheck}>接続を確かめる</Button>
                : !rowsOk ? <Button type="button" variant="primary" disabled={busy || checkRunning} onClick={() => void runCheck()} busy={checkRunning}
                  busyLabel="確かめています…">もう一度確かめる</Button>
                : <Button type="submit" form="account-registration" variant="primary" disabled={busy}
                  busy={busyAction === 'save'} busyLabel="登録しています…">このアカウントを登録する</Button>}
            </>}
        />}
      {currentStep === 4 ? <RegistrationUnsavedGuard dirty={registrationStyle.dirty} busy={registrationStyle.busy} onDiscard={() => { registrationStyle.discard(); rememberRegistrationPresentation(presentationKey, { choice: '' }) }} /> : null}
      {!createdId && currentStep < 4 && (form.channelSecret || form.loginChannelSecret || busyAction || checkRunning) ? <RegistrationUnsavedGuard dirty={Boolean(form.channelSecret || form.loginChannelSecret)} busy={Boolean(busyAction) || checkRunning} onDiscard={() => setForm(current => ({ ...current, channelSecret: '', loginChannelSecret: '' }))} /> : null}
      {stepUp && <StepUpPrompt request={stepUp} onDone={() => setStepUp(null)} onClose={() => setStepUp(null)} />}
    </PageFrame></SaveErrorScope>
  )
}
