'use client'

import { notifySaved } from '@/components/shared/toast'
import { FormLeaveGuard } from '@/components/shared/form-leave-guard'
import { SaveErrorField, SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import EntitySelect from '@/components/shared/entity-select'
import { isConflictResponse, CONFLICT_TEXT } from '@/components/shared/save-conflict'

/*
 * 受信箱の「割り当てと返事の期限」の引き出し（板 L6pGz・要件 G3 / C12）。
 * 口：inboxRoutingApi（GET/PUT /api/inbox/routing-settings、POST/GET /api/inbox/routing/apply-unassigned）。
 * 対象は LINE の会話のみ（Instagram・店舗メールは担当・期限の対象外）。
 * 無効化・閲覧専用になった旧対象者が保存済み設定に残っている場合も、どの割り当て方でも外して保存できるように表示する。
 */
import { useEffect, useRef, useState } from 'react'
import type { InboxFirstResponseSettings, InboxRoutingTarget, InboxStrategy, StaffMember } from '@line-crm/shared'
import Drawer from '@/components/shared/drawer'
import Button from '@/components/shared/button'
import Checkbox from '@/components/shared/checkbox'
import Notice from '@/components/shared/notice'
import ListState from '@/components/shared/list-state'
import SegmentedControl from '@/components/shared/segmented'
import Select from '@/components/shared/select'
import Toggle from '@/components/shared/toggle'
import NumberInput from '@/components/shared/number-field'
import { Field } from '@/components/shared/form-controls'
import { api } from '@/lib/api'
import { inboxRoutingApi, type InboxAssignmentJobStatus } from '@/lib/api/helpers/gap1'
import { describeApiFailure } from '@/components/shared/api-error-message'
import styles from './routing-drawer.module.css'

const MIN_MINUTES = 5
const MAX_MINUTES = 1440
/** 契約：期限の15分前から金の札。いまは変えられない固定値。 */
const SOON_MINUTES = 15
const STRATEGIES: ReadonlyArray<{ value: InboxStrategy; label: string }> = [
  { value: 'none', label: 'しない' },
  { value: 'even', label: '均等' },
  { value: 'priority', label: '優先順' },
  { value: 'random_weighted', label: 'ランダム' },
]

type Team = { id: string; name: string }
type Person = { id: string; name: string }

function isAssignableStaff(person: StaffMember, accountId: string): boolean {
  if (!person.isActive) return false
  if (person.inviteStatus && person.inviteStatus !== 'active') return false
  if (person.role === 'viewer' || person.readOnly || person.roleBundle === 'view_only') return false
  if (
    person.accountScope === 'accounts' &&
    Array.isArray(person.scopedLineAccountIds) &&
    !person.scopedLineAccountIds.includes(accountId)
  ) {
    return false
  }
  if (person.role === 'staff') {
    if (Array.isArray(person.permissionKeys)) return person.permissionKeys.includes('/chats')
    if (person.permissionScope && 'inbox' in person.permissionScope) return person.permissionScope.inbox === 'edit'
  }
  return true
}

function normalizeTargets(targets?: InboxRoutingTarget[]): InboxRoutingTarget[] {
  return (targets ?? []).map((item) => ({
    staffId: item.staffId,
    priority: item.priority,
    cap: item.cap,
  }))
}

export default function RoutingDrawer({ accountId, open, inFlightSaves: externalSaves, onClose, onSaved }: {
  accountId: string
  open: boolean
  inFlightSaves?: Set<string>
  onClose: () => void
  /** 保存したあと、一覧の札を取り直す。 */
  onSaved: (settings: InboxFirstResponseSettings) => void
}) {
  const contextRef = useRef({ accountId, open })
  contextRef.current = { accountId, open }
  const aliveRef = useRef(true)
  useEffect(() => { aliveRef.current = true; return () => { aliveRef.current = false } }, [])
  const localSavesRef = useRef(new Set<string>())
  const inFlightSavesRef = { current: externalSaves ?? localSavesRef.current }
  const windowRef = useRef<object>({})
  const saveErrors = useSaveFormErrors()

  const [settings, setSettings] = useState<InboxFirstResponseSettings | null>(null)
  const [draft, setDraft] = useState<InboxFirstResponseSettings | null>(null)
  const [teams, setTeams] = useState<Team[]>([])
  const [teamsStatus, setTeamsStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [teamsRetry, setTeamsRetry] = useState(0)
  const [people, setPeople] = useState<Person[]>([])
  const [staffNames, setStaffNames] = useState<Record<string, string>>({})
  const [peopleLoaded, setPeopleLoaded] = useState(false)
  const [peopleFailed, setPeopleFailed] = useState(false)
  const [loadError, setLoadError] = useState<unknown>(null)
  const [minutesText, setMinutesText] = useState('30')
  const [saving, setSaving] = useState(false)
  const [job, setJob] = useState<InboxAssignmentJobStatus | null>(null)
  const [jobError, setJobError] = useState('')
  const [jobStarting, setJobStarting] = useState(false)
  const jobStartLock = useRef(false)
  const jobKey = useRef<string | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    setJob(null)
    setJobError('')
    jobKey.current = null
  }, [accountId])

  useEffect(() => {
    windowRef.current = {}
    setSaving(false)
    if (!open) return
    let live = true
    setSettings(null); setDraft(null); setLoadError(null); setError('')
    setPeople([]); setStaffNames({}); setPeopleLoaded(false); setPeopleFailed(false)
    void inboxRoutingApi.get(accountId).then((res) => {
      if (!live) return
      setSettings(res.data); setDraft(res.data); setMinutesText(String(res.data.firstResponseMinutes))
    }, (caught) => { if (live) setLoadError(caught) })
    void Promise.resolve().then(() => api.staff.list(accountId)).then((res) => {
      if (!live || !res.success) return
      const names: Record<string, string> = {}
      const eligible: Person[] = []
      for (const person of res.data) {
        names[person.id] = person.name
        if (isAssignableStaff(person, accountId)) {
          eligible.push({ id: person.id, name: person.name })
        }
      }
      setStaffNames(names)
      setPeople(eligible)
      setPeopleLoaded(true)
    }, () => { if (live) setPeopleFailed(true) })
    return () => { live = false }
  }, [open, accountId])

  useEffect(() => {
    if (!open) return
    let live = true
    setTeams([])
    setTeamsStatus('loading')
    void api.notifications.teams.list(accountId).then((res) => {
      if (!live) return
      if (!res.success) { setTeamsStatus('error'); return }
      setTeams(res.data.filter((team) => !team.archivedAt).map((team) => ({ id: team.id, name: team.name })))
      setTeamsStatus('ready')
    }, () => { if (live) setTeamsStatus('error') })
    return () => { live = false }
  }, [open, accountId, teamsRetry])

  useEffect(() => {
    if (!open || !job || !['pending', 'running'].includes(job.status)) return
    let live = true
    const timer = window.setTimeout(() => {
      void inboxRoutingApi.assignmentJob(accountId, job.id).then(
        (result) => { if (live) setJob(result.data) },
        () => { if (live) setJobError('進捗を確認できませんでした。もう一度確認してください。') },
      )
    }, 2500)
    return () => { live = false; window.clearTimeout(timer) }
  }, [open, accountId, job])

  useEffect(() => {
    if (job && ['succeeded', 'failed'].includes(job.status)) jobKey.current = null
  }, [job])

  const applyExisting = async () => {
    if (jobStartLock.current) return
    const targetAccountId = accountId
    jobStartLock.current = true
    setJobStarting(true)
    setJobError('')
    jobKey.current ??= crypto.randomUUID()
    try {
      const result = await inboxRoutingApi.applyUnassigned(targetAccountId, jobKey.current)
      if (aliveRef.current && contextRef.current.accountId === targetAccountId) setJob(result.data)
    } catch {
      if (aliveRef.current && contextRef.current.accountId === targetAccountId) {
        setJobError('割り当てを開始できませんでした。時間をおいてもう一度お試しください。')
      }
    } finally {
      jobStartLock.current = false
      if (aliveRef.current) setJobStarting(false)
    }
  }

  const minutes = Number(minutesText)
  const minutesValid = Number.isInteger(minutes) && minutes >= MIN_MINUTES && minutes <= MAX_MINUTES
  const currentStrategy: InboxStrategy = draft?.strategy ?? 'none'
  const currentTargets = normalizeTargets(draft?.targets)
  const savedStrategy: InboxStrategy = settings?.strategy ?? 'none'
  const savedTargets = normalizeTargets(settings?.targets)
  const serverAssignableIds = Array.isArray(settings?.assignableStaffIds)
    ? new Set(settings.assignableStaffIds)
    : null
  const selectablePeople = serverAssignableIds
    ? people.filter((person) => serverAssignableIds.has(person.id))
    : people
  const eligibleIds = new Set(selectablePeople.map((person) => person.id))
  const invalidSavedTargets = peopleLoaded && !peopleFailed
    ? currentTargets.filter((item) => !eligibleIds.has(item.staffId))
    : []

  const targetsValid = currentTargets.every(
    (item) =>
      Number.isInteger(item.priority) && item.priority >= 1 && item.priority <= 100 &&
      Number.isInteger(item.cap) && item.cap >= 1 && item.cap <= 999,
  )

  const dirty = Boolean(settings && draft && (
    savedStrategy !== currentStrategy ||
    JSON.stringify(savedTargets) !== JSON.stringify(currentTargets) ||
    settings.enabled !== draft.enabled ||
    settings.businessHoursOnly !== draft.businessHoursOnly ||
    settings.escalateTeamId !== draft.escalateTeamId ||
    settings.firstResponseMinutes !== (minutesValid ? minutes : settings.firstResponseMinutes)
  ))

  const updateTargetNumber = (staffId: string, field: 'priority' | 'cap', raw: string) => {
    if (!draft) return
    const parsed = raw.trim() === '' ? 0 : Math.trunc(Number(raw))
    const value = Number.isFinite(parsed) ? parsed : 0
    setDraft({
      ...draft,
      targets: currentTargets.map((item) => (item.staffId === staffId ? { ...item, [field]: value } : item)),
    })
  }

  const removeTarget = (staffId: string) => {
    if (!draft) return
    setDraft({ ...draft, targets: currentTargets.filter((item) => item.staffId !== staffId) })
  }

  const save = async () => {
    const targetAccountId = accountId
    const startedWindow = windowRef.current
    if (!settings || !draft || saving || inFlightSavesRef.current.has(targetAccountId)) return
    if (!minutesValid) { setError(`最初の返事までは ${MIN_MINUTES}〜${MAX_MINUTES} 分で入れてください。`); return }
    if (currentStrategy !== 'none' && currentTargets.length === 0) {
      setError('自動割り当てを使うときは、対象の担当者を1人以上選んでください。')
      return
    }
    if (!targetsValid) {
      setError('優先順は 1〜100、上限は 1〜999 件の整数で入れてください。')
      return
    }
    inFlightSavesRef.current.add(targetAccountId)
    setSaving(true); setError('')
    try {
      const res = await inboxRoutingApi.save(targetAccountId, {
        strategy: currentStrategy,
        targets: currentTargets,
        enabled: draft.enabled,
        firstResponseMinutes: minutes,
        businessHoursOnly: draft.businessHoursOnly,
        escalateTeamId: draft.escalateTeamId,
        expectedVersion: settings.version,
      })
      if (!aliveRef.current || windowRef.current !== startedWindow || contextRef.current.accountId !== targetAccountId || !contextRef.current.open) return
      notifySaved('「割り当てと返事の期限」を保存しました')
      onSaved(res.data)
      onClose()
    } catch (caught) {
      if (!aliveRef.current || windowRef.current !== startedWindow || contextRef.current.accountId !== targetAccountId || !contextRef.current.open) return
      saveErrors.capture(caught)
      setError(isConflictResponse(caught)
        ? CONFLICT_TEXT.routing
        : describeApiFailure(caught, '保存'))
    } finally {
      inFlightSavesRef.current.delete(targetAccountId)
      if (aliveRef.current && windowRef.current === startedWindow) setSaving(false)
    }
  }

  return (<SaveErrorScope errors={saveErrors}>{(
    <>
    <FormLeaveGuard dirty={open && dirty} busy={saving} />
    <Drawer open={open} title="割り当てと返事の期限" description="LINE の新しい会話を、だれが・いつまでに返すかを決めます" width="editor" heightMode="viewport" dirty={dirty} busy={saving} error={error} onClose={onClose}
      footer={<div className={styles.footerRow}>
        <Button onClick={onClose} disabled={saving}>キャンセル</Button>
        <Button variant="primary" onClick={() => void save()} disabled={!dirty || saving} busy={saving}>保存する</Button>
      </div>}>
      {loadError ? <ListState kind="error" error={loadError} onRetry={() => { setLoadError(null); return inboxRoutingApi.get(accountId).then((res) => { setSettings(res.data); setDraft(res.data); setMinutesText(String(res.data.firstResponseMinutes)) }, setLoadError) }} />
        : !draft ? <ListState kind="loading" />
          : (
            <div className={styles.body}>
              <section className={styles.card} aria-labelledby="routing-strategy-heading">
                <h3 id="routing-strategy-heading" className={styles.cardTitle}>割り当て方</h3>
                <p className={styles.note}>LINE の会話を対象に自動で担当を付けます（Instagram・店舗メールは対象外です）。</p>
                <SegmentedControl aria-label="割り当て方" options={[...STRATEGIES]} value={currentStrategy} onChange={(strategy) => setDraft({ ...draft, strategy })} />
                {currentStrategy === 'random_weighted' ? <p className={styles.note}>ランダムに選ぶときも優先順を重みとして反映します。</p> : null}
                {settings && savedStrategy !== 'none' ? (
                  <>
                    <div className={styles.bulkRow}>
                      <span className={styles.note}>{`今の未割り当て ${settings.unassignedCount ?? '—'} 件`}</span>
                      <Button
                        variant="secondary"
                        busy={jobStarting}
                        disabled={dirty || jobStarting || Boolean(job && ['pending', 'running'].includes(job.status))}
                        onClick={() => void applyExisting()}
                      >
                        今の未割り当てにも当てる
                      </Button>
                    </div>
                    {job ? (
                      <Notice tone={job.status === 'failed' ? 'danger' : job.status === 'succeeded' ? 'success' : 'info'}>
                        {job.status === 'succeeded'
                          ? `${job.assigned} 件を割り当て、${job.skipped} 件は見送りました。`
                          : job.status === 'failed'
                            ? '割り当てを完了できませんでした。時間をおいてもう一度お試しください。'
                            : `割り当て中（${job.assigned + job.skipped} / ${job.total} 件）`}
                      </Notice>
                    ) : null}
                    {jobError ? (
                      <Notice
                        tone="warn"
                        action={job ? (
                          <Button
                            variant="secondary"
                            onClick={() => {
                              setJobError('')
                              void inboxRoutingApi.assignmentJob(accountId, job.id).then(
                                (result) => setJob(result.data),
                                () => setJobError('進捗を確認できませんでした。'),
                              )
                            }}
                          >
                            もう一度確認する
                          </Button>
                        ) : undefined}
                      >
                        {jobError}
                      </Notice>
                    ) : null}
                  </>
                ) : null}
                {invalidSavedTargets.length > 0 ? (
                  <>
                    <Notice tone="warn">割り当てられない担当者（無効化・閲覧専用・トーク権限なし）が含まれています。チェックを外して保存してください。</Notice>
                    <div className={styles.targetList}>
                      {invalidSavedTargets.map((item) => (
                        <Checkbox
                          key={item.staffId}
                          checked
                          onCheckedChange={(checked) => { if (!checked) removeTarget(item.staffId) }}
                        >
                          {`${staffNames[item.staffId] ?? settings?.targetNames?.[item.staffId] ?? '対象外の担当者'}（現在割り当て不可）`}
                        </Checkbox>
                      ))}
                    </div>
                  </>
                ) : null}
                {currentStrategy !== 'none' ? (
                  <div className={styles.targetList}>
                    <p className={styles.note}>対象の担当者と、優先順（小さいほど先）・未対応の上限を決めます。</p>
                    {peopleFailed ? <Notice tone="warn">担当者を読み込めませんでした。引き出しを開き直してください。</Notice> : null}
                    {selectablePeople.map((person) => {
                      const target = currentTargets.find((item) => item.staffId === person.id)
                      const priorityInvalid = Boolean(target && (!Number.isInteger(target.priority) || target.priority < 1 || target.priority > 100))
                      const capInvalid = Boolean(target && (!Number.isInteger(target.cap) || target.cap < 1 || target.cap > 999))
                      return (
                        <div className={styles.targetRow} key={person.id}>
                          <Checkbox
                            checked={Boolean(target)}
                            onCheckedChange={(checked) =>
                              setDraft({
                                ...draft,
                                targets: checked
                                  ? [...currentTargets, { staffId: person.id, priority: 1, cap: 10 }]
                                  : currentTargets.filter((item) => item.staffId !== person.id),
                              })
                            }
                          >
                            {person.name}
                          </Checkbox>
                          {target ? (
                            <div className={styles.pair}>
                              <Field label="優先順" htmlFor={`routing-priority-${person.id}`}>
                                <NumberInput
                                  id={`routing-priority-${person.id}`}
                                  numericText
                                  inputMode="numeric"
                                  value={target.priority > 0 ? String(target.priority) : ''}
                                  invalid={priorityInvalid}
                                  onChange={(event) => updateTargetNumber(person.id, 'priority', event.target.value)}
                                />
                              </Field>
                              <Field label="上限" htmlFor={`routing-cap-${person.id}`}>
                                <NumberInput
                                  id={`routing-cap-${person.id}`}
                                  numericText
                                  inputMode="numeric"
                                  unit="件"
                                  value={target.cap > 0 ? String(target.cap) : ''}
                                  invalid={capInvalid}
                                  onChange={(event) => updateTargetNumber(person.id, 'cap', event.target.value)}
                                />
                              </Field>
                            </div>
                          ) : null}
                        </div>
                      )
                    })}
                  </div>
                ) : null}
              </section>

              <section className={styles.card} aria-labelledby="routing-sla-heading">
                <h3 id="routing-sla-heading" className={styles.cardTitle}>返事の期限</h3>
                <div className={styles.switchRow}>
                  <span id="routing-sla-label">返事の期限を使う（初めはオフ）</span>
                  <Toggle label="返事の期限を使う" checked={draft.enabled} onChange={(next) => setDraft({ ...draft, enabled: next })} />
                </div>
                <div className={styles.pair}>
                  <Field label="最初の返事まで" required htmlFor="routing-minutes">
                    <SaveErrorField names={["firstResponseMinutes"]}><NumberInput id="routing-minutes" numericText inputMode="numeric" unit="分" value={minutesText} disabled={!draft.enabled}
                      invalid={!minutesValid} onChange={(event) => setMinutesText(event.target.value)} /></SaveErrorField>
                  </Field>
                  <Field label="金の印を出す" htmlFor="routing-soon">
                    <Select id="routing-soon" aria-label="金の印を出す" size="full" disabled value="soon" onChange={() => {}} options={[{ value: 'soon', label: `残り ${SOON_MINUTES} 分から` }]} />
                  </Field>
                </div>
                <Checkbox checked={draft.businessHoursOnly} disabled={!draft.enabled} onCheckedChange={(next) => setDraft({ ...draft, businessHoursOnly: next })}>
                  営業時間の中だけ数える（Googleビジネスの営業時間を使用）
                </Checkbox>
                <Field label="過ぎたら知らせる先" htmlFor="routing-team">
                  <EntitySelect id="routing-team" aria-label="過ぎたら知らせる先" noun="通知チーム" candidatesStatus={teamsStatus} candidatesFixed={['']} onRetryCandidates={() => setTeamsRetry((n) => n + 1)} size="full" disabled={!draft.enabled} value={draft.escalateTeamId ?? ''}
                    onChange={(value) => setDraft({ ...draft, escalateTeamId: value || null })}
                    options={[{ value: '', label: '担当者だけに知らせる' }, ...teams.map((team) => ({ value: team.id, label: `通知チーム：${team.name}` }))]} />
                </Field>
                <p className={styles.note}>期限の15分前に担当へ、過ぎたら担当へ、過ぎて30分で選んだ知らせる先へ、管理画面の通知で知らせます。</p>
              </section>
              {draft.enabled && !minutesValid ? <Notice tone="warn">{`最初の返事までは ${MIN_MINUTES}〜${MAX_MINUTES} 分で入れてください。`}</Notice> : null}
            </div>
          )}
    </Drawer>
    </>
  )}</SaveErrorScope>)
}
