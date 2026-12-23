'use client'
import { describeApiFailure } from '@/components/shared/api-error-message'
import { formatYen } from '@line-crm/shared';
import { notifySaved } from '@/components/shared/toast';
import { useEffect, useRef, useState } from 'react';
import Link from '@/components/shared/list-navigation'
import { useListNavigationRouter as useRouter } from '@/components/shared/list-navigation';
import { Check, Tag as TagIcon, Workflow } from 'lucide-react';
import type { Scenario, Tag } from '@line-crm/shared';
import { api } from '@/lib/api';
import { formatNumber } from '@/lib/format';
import { canManageRole, useStaffRole } from '@/lib/staff-role';
import { useUnsavedGuard } from '@/lib/use-unsaved-guard';
import { UnsavedLeaveDialog } from '@/lib/unsaved-leave-dialog';
import { useAccount } from '@/contexts/account-context';
import { usePageCrumbs, usePageTitle } from '@/components/shell/page-chrome';
import { CreatePage } from '@/components/templates';
import Button from '@/components/shared/button'
import { EntityKindField, EntityKindDialog } from '@/components/shared/entity-picker-sources';
import { TextField } from '@/components/shared/text-field';
import FixedActionList from '@/components/shared/fixed-action-list';
import { useFormErrors } from '@/lib/use-form-errors';
import ValidationSummary from '@/components/shared/validation-summary'
import { FieldError, Field } from '@/components/shared/form-controls';
import styles from './create.module.css'
import NumberInput from '@/components/shared/number-field'
import { SaveErrorField, SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors';
import ReadOnlyNotice from '@/components/shared/read-only-notice'
import Notice from '@/components/shared/notice'
import Card, { CardHeader } from '@/components/shared/card'
import { SettingsFormRow } from '@/components/shared/settings-form-card'

/*
 * 案件を作る画面。CreatePage に4つの段（どんな案件か・何を成果として数えるか・
 * いくら払うか・成果を認めたときにすること）と右列のプレビュー・注意書きを渡す。
 * 成果地点を案件へ紐付ける API がまだ無いため、保存できない理由と既存設定への導線を表示する。
 */

const OFFER_LIST_PATH = '/conversions?tab=offers'

/** 報酬の数の断り方（今の画面と同じ文）。 */
export function rewardIntegerError(value: string, kind: 'amount' | 'miles'): string | null {
  if (!value.trim()) return null
  const reward = Number(value)
  const label = kind === 'amount' ? '報酬額' : '報酬マイル'
  if (!Number.isFinite(reward) || reward < 0) return `${label}は0以上で入力してください`
  if (!Number.isInteger(reward)) {
    return kind === 'amount'
      ? '報酬額は小数ではなく、1円単位の整数で入力してください'
      : '報酬マイルは小数ではなく、整数で入力してください'
  }
  return null
}

type Fetch = 'loading' | 'ready' | 'failed'

export default function AffiliateOfferCreateV8() {
  const saveErrors = useSaveFormErrors()
  usePageTitle('案件を作る')
  /* 一覧へは上部のパンくずから戻るため、ヘッダーに個別の戻るボタンは置かない。 */
  usePageCrumbs([{ label: '成果とアフィリエイト', href: '/affiliates' }])
  const router = useRouter()
  const role = useStaffRole()
  const canEdit = canManageRole(role)
  const { selectedAccountId, selectedAccount } = useAccount()
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [rewardAmount, setRewardAmount] = useState('')
  const [rewardMiles, setRewardMiles] = useState('')
  const [tagId, setTagId] = useState('')
  const [scenarioId, setScenarioId] = useState('')
  const [tagEnabled, setTagEnabled] = useState(false)
  const [scenarioEnabled, setScenarioEnabled] = useState(false)
  const [createdId, setCreatedId] = useState<string | null>(null)
  const [tags, setTags] = useState<Tag[]>([])
  const [scenarios, setScenarios] = useState<Scenario[]>([])
  const [tagsFetch, setTagsFetch] = useState<Fetch>('loading')
  const [scenariosFetch, setScenariosFetch] = useState<Fetch>('loading')
  const [candidateSeq, setCandidateSeq] = useState(0)
  const [operationId, setOperationId] = useState(() => crypto.randomUUID())
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [saveNote, setSaveNote] = useState('')

  /* アカウントを替えたら、前のアカウントの下書き・タグ・シナリオは持ち越さない。 */
  const draftAccountRef = useRef(selectedAccountId)
  useEffect(() => {
    if (draftAccountRef.current === selectedAccountId) return
    draftAccountRef.current = selectedAccountId
    setCreatedId(null)
    setOperationId(crypto.randomUUID())
    setTagId('')
    setScenarioId('')
    setTagEnabled(false)
    setScenarioEnabled(false)
  }, [selectedAccountId])

  useEffect(() => {
    let cancelled = false
    if (!selectedAccountId) {
      setTags([])
      setScenarios([])
      setTagsFetch('ready')
      setScenariosFetch('ready')
      return () => { cancelled = true }
    }
    setTags([])
    setScenarios([])
    setTagsFetch('loading')
    setScenariosFetch('loading')
    const accountParams = { accountId: selectedAccountId }
    void Promise.allSettled([api.tags.list(accountParams), api.scenarios.list(accountParams)]).then(([t, s]) => {
      if (cancelled) return
      if (t.status === 'fulfilled' && t.value.success) {
        setTags(t.value.data)
        setTagsFetch('ready')
      } else {
        setTags([])
        setTagsFetch('failed')
      }
      if (s.status === 'fulfilled' && s.value.success) {
        setScenarios(s.value.data as unknown as Scenario[])
        setScenariosFetch('ready')
      } else {
        setScenarios([])
        setScenariosFetch('failed')
      }
    })
    return () => { cancelled = true }
  }, [selectedAccountId, candidateSeq])

  const yen = rewardAmount ? Number(rewardAmount) : 0
  const miles = rewardMiles ? Number(rewardMiles) : 0

  /* 欄に結び付く誤りは欄で知らせて1つ目へ移る。上の帯はアカウントと候補の読み込みだけ。 */
  const fields = useFormErrors()
  fields.define('name', '案件名', () => (name.trim() ? null : '案件名を入力してください'), { required: true })
  fields.define('amount', '報酬額（円）', () => (!rewardAmount && !rewardMiles ? '報酬（円かマイル）のどちらかを入れてください' : rewardIntegerError(rewardAmount, 'amount')), { required: !rewardMiles })
  fields.define('miles', 'マイル', () => rewardIntegerError(rewardMiles, 'miles'), { required: false })
  fields.define('tag', '付けるタグ', () => (tagEnabled && !tagId ? '付けるタグを選んでください' : null), { required: tagEnabled })
  fields.define('scenario', '開始するシナリオ', () => (scenarioEnabled && !scenarioId ? '開始するシナリオを選んでください' : null), { required: scenarioEnabled })
  const describedBy = (key: string) => (fields.invalid(key) ? `of-${key}-error` : undefined)

  const validate = (): string | null => {
    if (!selectedAccountId) return 'LINEアカウントを選んでください（画面上部で選べます）'
    if (tagsFetch === 'failed' || scenariosFetch === 'failed') {
      return 'タグまたはシナリオの候補を読み込めませんでした。「もう一度読み込む」で取り直してから保存してください'
    }
    return null
  }

  const reset = () => {
    setName('')
    setDescription('')
    setRewardAmount('')
    setRewardMiles('')
    setTagId('')
    setScenarioId('')
    setTagEnabled(false)
    setScenarioEnabled(false)
    setCreatedId(null)
    setOperationId(crypto.randomUUID())
  }

  /* `publish` が真なら公開で作る（保存して公開）。偽なら下書きで作り、続けて作れるよう空にする。 */
  const runSave = async (publish: boolean) => {
    if (saving) return
    if (fields.submit().length > 0) {
      setSaveError('')
      setSaveNote('')
      return
    }
    const invalid = validate()
    if (invalid) {
      setSaveError(invalid)
      setSaveNote('')
      return
    }
    if (!selectedAccountId) return
    setSaving(true)
    setSaveError('')
    setSaveNote('')
    try {
      const fields = {
        name: name.trim(),
        description: description.trim() || null,
        rewardAmount: rewardAmount ? Number(rewardAmount) : undefined,
        rewardMiles: rewardMiles ? Number(rewardMiles) : undefined,
        tagId: tagId || null,
        scenarioId: scenarioId || null,
      }
      let offerId = createdId
      if (!offerId) {
        const res = await api.affiliateOffers.create({ ...fields, lineAccountId: selectedAccountId, isActive: publish, operationId })
        if (!res.success) throw new Error('案件を作成できませんでした。LINEアカウントを選び直してください')
        offerId = res.data.id
        setCreatedId(offerId)
        if (res.data.isActive !== publish) {
          const fix = await api.affiliateOffers.update(offerId, { isActive: publish })
          if (!fix.success) throw new Error('案件の公開状態を変えられませんでした。一覧で状態を確認してください')
        }
      } else {
        const update = await api.affiliateOffers.update(offerId, { ...fields, isActive: publish })
        if (!update.success) throw new Error('案件の変更を保存できませんでした。もう一度押してください')
      }
      if (publish) {
        router.push(`${OFFER_LIST_PATH}&highlight=${encodeURIComponent(offerId)}`)
      } else {
        reset()
        notifySaved('下書きに保存しました。続けて作れます。')
      }
    } catch (caught) {
      const fieldFailure = saveErrors.capture(caught)

      { if (!fieldFailure)
      setSaveError(describeApiFailure(caught, '保存')) }
    } finally {
      setSaving(false)
    }
  }

  const dirty = Boolean(name || description || rewardAmount || rewardMiles || tagId || scenarioId || tagEnabled || scenarioEnabled)
  const { leaveTarget, confirmLeave, cancelLeave } = useUnsavedGuard({ dirty, busy: saving })

  const tagName = tags.find((tag) => tag.id === tagId)?.name ?? null
  const scenarioName = scenarios.find((item) => item.id === scenarioId)?.name ?? null

  const retry = (what: string) => (
    <div className={styles.retry}>
      <Notice tone="danger" >{`${what}の候補を読み込めませんでした。`}</Notice>
      <Button type="button" variant="secondary" size="compact" onClick={() => setCandidateSeq((n) => n + 1)}>もう一度読み込む</Button>
    </div>
  )

  const preview = (
    <>
      <Card variant="aside" contentPadding="var(--space-16)" gap="var(--space-8)" aria-labelledby="af-new-preview">
        <CardHeader size="stacked" titleId="af-new-preview" title="アフィリエイターの画面での見え方" meta="公開するとこう見えます" />
        <Card surface="muted" corner="control" padding="compact" layout="vertical" gap="tight">
          <p className={styles.previewName}>{name.trim() || '（案件名）'}</p>
          {description.trim() ? <p className={styles.previewDesc}>{description.trim()}</p> : null}
          <p className={styles.previewReward}>{`報酬 ${formatYen(yen)}${miles > 0 ? ` ＋ ${formatNumber(miles)}マイル` : ''} / 件`}</p>
        </Card>
      </Card>
      <Card variant="aside" contentPadding="var(--space-16)" gap="var(--space-8)" aria-labelledby="af-new-care">
        <CardHeader size="stacked" titleId="af-new-care" title="気をつけること" />
        <ul className={styles.careList}>
          <li>・公開中の案件の報酬額を変えると、変えたあとの成果から新しい額になります</li>
          <li>{`・紹介リンクを開いた方は「${selectedAccount ? selectedAccount.name : '上部で選んだLINEアカウント'}」へ案内します。ほかのアカウントに作るときは、先に上部で切り替えてください`}</li>
        </ul>
      </Card>
    </>
  )

  if (!canEdit) return <CreatePage boardId="Td4TN" title="案件を作る" readOnly footerActions={<Button href="/affiliates">一覧へ戻る</Button>}>{null}</CreatePage>

  return (
    <SaveErrorScope errors={saveErrors}><CreatePage
      hidePreviewWhenNarrow
      boardId="Td4TN"

      title="案件を作る"
      help="「何を紹介すると、いくら払うか」を決めます。公開すると、アフィリエイターの画面に出ます。"
      previewLabel="アフィリエイターの見え方を見る"
      previewTitle="アフィリエイターの見え方"
      preview={preview}
      status={canEdit ? (saving ? '保存しています' : createdId ? '下書きを保存済み・続きを作れます' : undefined) : undefined}
      footerActions={(
        <>
          <Button href="/affiliates">キャンセル</Button>
          {canEdit ? (
            <>
              <Button variant="secondary" disabled={saving} busy={saving} busyLabel="保存中…" onClick={() => runSave(false)}>
                保存して続けて作る
              </Button>
              <Button variant="primary" disabled={saving} busy={saving} busyLabel="保存中…" onClick={() => runSave(true)}>
                <Check size={16} aria-hidden="true" />保存して公開
              </Button>
            </>
          ) : null}
        </>
      )} dirty={false}
    >
      {canEdit ? null : <div className={styles.viewerBand}><ReadOnlyNotice role="status">閲覧のみで見ています。案件を作るのはオーナーか管理者に頼んでください。</ReadOnlyNotice></div>}
      {saveError ? <Notice tone="danger" >{saveError}</Notice> : null}
      {saveNote ? <p className={styles.note} role="status">{saveNote}</p> : null}
      <ValidationSummary problems={fields.listProblems()} onFocusFirst={fields.focusFirst} minProblems={2} />

      <Card variant="form" aria-labelledby="af-new-what">
        <CardHeader size="stacked" titleId="af-new-what" title="どんな案件か" meta="アフィリエイターの画面に出ます" />
        <Field requirement={fields.requirement('name')} label="案件名" htmlFor="of-name"><SaveErrorField names={["name"]}><TextField {...fields.bind('name')} invalid={fields.invalid('name')} aria-describedby={describedBy('name')} id="of-name" value={name} onChange={(event) => setName(event.target.value)} placeholder="例：定期便の初回" maxLength={120} readOnly={!canEdit} /></SaveErrorField>
<FieldError id="of-name-error">{fields.error('name')}</FieldError></Field>
        <Field label="説明" htmlFor="of-description"><SaveErrorField names={["description"]}><TextField id="of-description" value={description} onChange={(event) => setDescription(event.target.value)} placeholder="例：初回の定期便をお申し込みいただいた方が対象です。" maxLength={500} readOnly={!canEdit} /></SaveErrorField></Field>
      </Card>

      <Card variant="form" aria-labelledby="af-new-point">
        <CardHeader size="stacked" titleId="af-new-point" title="何を成果として数えるか" />
        <Notice tone="info" action={<Button href="/conversions" variant="text">成果地点を見る</Button>}>
          成果地点と案件をつなぐ設定は、まだ保存できません。今は案件ごとの報酬を決められます。
        </Notice>
      </Card>

      <Card variant="form" aria-labelledby="af-new-reward">
        <CardHeader size="stacked" titleId="af-new-reward" title="いくら払うか" meta="アフィリエイター側の決まりが「定額」のときにこの額を使います" />
        <SettingsFormRow>
          <Field requirement={fields.requirement('amount')} label="報酬額（円）" htmlFor="of-amount"><SaveErrorField names={["rewardAmount","reward_amount"]}><NumberInput unit="円" {...fields.bind('amount')} invalid={fields.invalid('amount')} aria-describedby={describedBy('amount')} id="of-amount" type="number" min={0} step={1} value={rewardAmount} onChange={(event) => setRewardAmount(event.target.value)} placeholder="2000" readOnly={!canEdit} /></SaveErrorField>
<FieldError id="of-amount-error">{fields.error('amount')}</FieldError></Field>
          <Field requirement={fields.requirement('miles')} label="マイル" htmlFor="of-miles" help={<>現金とマイルは併用できます。マイルは標準プログラムで付けます。</>}><SaveErrorField names={["rewardMiles","reward_miles"]}><NumberInput {...fields.bind('miles')} invalid={fields.invalid('miles')} aria-describedby={describedBy('miles')} id="of-miles" type="number" min={0} step={1} value={rewardMiles} onChange={(event) => setRewardMiles(event.target.value)} placeholder="200" readOnly={!canEdit} /></SaveErrorField>
<FieldError id="of-miles-error">{fields.error('miles')}</FieldError></Field>
        </SettingsFormRow>
      </Card>

      <Card variant="form" aria-labelledby="af-new-after">
        <CardHeader size="stacked" titleId="af-new-after" title="成果を認めたときにすること" optional />
        <FixedActionList readOnly={!canEdit} options={[
          { id: 'tag', label: 'タグを付ける', icon: TagIcon, enabled: tagEnabled,
            onEnabledChange: next => { setTagEnabled(next); if (!next) setTagId('') }, onSelect: setTagId,
            summary: tagName ?? 'タグを選んでください', disabled: tagsFetch !== 'ready', disabledReason: 'タグの候補を読み込んでから選べます',
            picker: { title: 'タグを選ぶ', items: tags.filter(t => (t.status ?? 'active') === 'active').map(t => ({ id: t.id, name: t.name })),
              render: ({ onConfirm, onCancel }) => <EntityKindDialog kind="tag" options={tags.filter(t => (t.status ?? 'active') === 'active')} onConfirm={id => onConfirm([id])} onCancel={onCancel} /> },
            editor: <div {...fields.bind('tag')}><SaveErrorField names={["tagId"]}><EntityKindField id="of-tag" kind="tag" label="付けるタグ" value={tagId} onChange={setTagId} clearable readOnly={!canEdit} invalid={fields.invalid('tag')} describedBy={fields.error('tag') ? 'of-tag-error' : undefined} options={tags.filter(t => (t.status ?? 'active') === 'active')} /></SaveErrorField><FieldError id="of-tag-error">{fields.error('tag')}</FieldError></div> },
          { id: 'scenario', label: 'シナリオ配信を始める', icon: Workflow, enabled: scenarioEnabled,
            onEnabledChange: next => { setScenarioEnabled(next); if (!next) setScenarioId('') }, onSelect: setScenarioId,
            summary: scenarioName ?? 'シナリオを選んでください', disabled: scenariosFetch !== 'ready', disabledReason: 'シナリオの候補を読み込んでから選べます',
            picker: { title: 'シナリオを選ぶ', items: scenarios.filter(item => item.isActive !== false).map(item => ({ id: item.id, name: item.name })),
              render: ({ onConfirm, onCancel }) => <EntityKindDialog kind="scenario" options={scenarios.filter(item => item.isActive !== false)} onConfirm={id => onConfirm([id])} onCancel={onCancel} /> },
            editor: <div {...fields.bind('scenario')}><SaveErrorField names={["scenarioId"]}><EntityKindField id="of-scenario" kind="scenario" label="開始するシナリオ" value={scenarioId} onChange={setScenarioId} clearable readOnly={!canEdit} invalid={fields.invalid('scenario')} describedBy={fields.error('scenario') ? 'of-scenario-error' : undefined} options={scenarios.filter(item => item.isActive !== false)} /></SaveErrorField><FieldError id="of-scenario-error">{fields.error('scenario')}</FieldError></div> },
        ]} />
        {tagsFetch === 'failed' ? retry('タグ') : null}
        {scenariosFetch === 'failed' ? retry('シナリオ') : null}
      </Card>

      <UnsavedLeaveDialog open={leaveTarget !== null} subject="入力した案件" onConfirm={confirmLeave} onCancel={cancelLeave} />
    </CreatePage></SaveErrorScope>
  )
}
