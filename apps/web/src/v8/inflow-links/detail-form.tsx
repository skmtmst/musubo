'use client'

import { useEffect, useRef, useState } from 'react'
import type { EntryRoute } from '@line-crm/shared'
import { ApiError, api, describeSaveFailure } from '@/lib/api'
import { missingInputsReason } from '@/lib/required-input-reason'
import { useUnsavedGuard } from '@/lib/use-unsaved-guard'
import { UnsavedLeaveDialog } from '@/lib/unsaved-leave-dialog'
import { withPermissionFailure } from '@/components/shared/api-error-message'
import Button from '@/components/shared/button'
import Card, { CardHeader } from '@/components/shared/card'
import Checkbox from '@/components/shared/checkbox'
import EntitySelect, { entityOptionMetadata } from '@/components/shared/entity-select'
import FolderSelect from '@/components/shared/folder-select'
import { Field } from '@/components/shared/form-controls'
import HelpTip from '@/components/shared/help-tip'
import ListState from '@/components/shared/list-state'
import Notice from '@/components/shared/notice'
import PermissionGatedButton from '@/components/shared/permission-gated-button'
import { SaveConflictBand, SaveConflictCompareDialog, isConflictResponse, useSaveConflict } from '@/components/shared/save-conflict'
import { SaveErrorField, SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import { SettingsFormRow } from '@/components/shared/settings-form-card'
import StickyBar from '@/components/shared/sticky-bar'
import { AffixedTextField, TextField } from '@/components/shared/text-field'
import { notifySaved } from '@/components/shared/toast'
import { EntryRulesSection, deliveryLines, entrySelections, useEntryRules } from '@/v8/friend-add/public/entry-rules/index'
import { usePermissionLockReason } from '@/components/shared/use-permission-lock-reason'
import CouponSettings from './coupon-settings'
import { focusField } from './focus-field'
import RouteNameField from './name-field'
import {
  ENTRY_DELIVERY_TITLE, NOTHING_DELIVERED_MESSAGE, RUN_COMMON_LABEL, RUN_COMMON_NOTE, ROUTE_SLUG_FORMAT_MESSAGE, ROUTE_SLUG_PATTERN, ROUTE_SLUG_TAKEN_MESSAGE,
  deliversNothing, routeSettingDifferences, routeSettings, sameRouteSettings,
  type RouteCandidates, type RouteSettings,
} from './route-form'
import { usePoolOptions } from './use-pool-members'
import { useSlugCheck } from './use-slug-check'
import styles from './detail.module.css'

const LIST_HREF = '/inflow-links'
const URL_PREFIX = `${(process.env.NEXT_PUBLIC_API_URL ?? '').replace(/\/$/, '')}/r/`

type FieldId = 'route-name' | 'route-slug' | 'route-coupon'

export default function RouteSettingsForm({ route, candidates, candidatesStatus, onRetryCandidates, folderNames, accountName, accountId, canEdit, onRouteChange }: {
  route: EntryRoute
  candidates: RouteCandidates
  candidatesStatus: 'loading' | 'ready' | 'error'
  onRetryCandidates: () => void
  folderNames: string[]
  accountName: string
  /** 共通の決まりを読むアカウント。 */
  accountId: string | null
  canEdit: boolean
  /** 保存や再読み込みで得た最新の経路を、画面全体へ返す。 */
  onRouteChange: (route: EntryRoute) => void
}) {
  const saveErrors = useSaveFormErrors()
  const lock = usePermissionLockReason(canEdit)
  const [saved, setSaved] = useState(() => routeSettings(route))
  const [version, setVersion] = useState(route.updatedAt)
  const [form, setForm] = useState<RouteSettings>(saved)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [warning, setWarning] = useState(false)
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<FieldId, string>>>({})
  const active = useRef(true)
  useEffect(() => { active.current = true; return () => { active.current = false } }, [])

  const accept = (next: EntryRoute) => {
    const settings = routeSettings(next)
    setSaved(settings)
    setForm(settings)
    setVersion(next.updatedAt)
    setFieldErrors({})
    setWarning(false)
    setError('')
    setRulesChanged(false)
    onRouteChange(next)
  }
  const conflict = useSaveConflict<EntryRoute>({
    contextKey: route.id,
    fetchLatest: async () => {
      const response = await api.entryRoutes.get(route.id)
      return response.success ? response.data : null
    },
    reload: async () => {
      try {
        const response = await api.entryRoutes.get(route.id)
        if (!response.success) throw new Error('reload_failed')
        if (!active.current) return
        accept(response.data)
        conflict.clear()
      } catch {
        if (active.current) setError('最新の内容を読み込めませんでした。入力は残っています。もう一度お試しください。')
      }
    },
  })

  /*
   * 受付・転送は設定と別に保存され、その応答や最新の読み込みで route だけが進む。
   * 設定が同じなら版だけ、違っても書きかけが無ければ中身ごと受け取る。
   * 書きかけがある時は古い版のままにして、保存の時に競合として知らせる。
   */
  const { clear: clearConflict } = conflict
  useEffect(() => {
    const settings = routeSettings(route)
    if (!sameRouteSettings(settings, saved)) {
      if (!sameRouteSettings(form, saved)) return
      setSaved(settings)
      setForm(settings)
      clearConflict()
    }
    setVersion(route.updatedAt)
  }, [route, saved, form, clearConflict])

  const dirty = canEdit && !sameRouteSettings(form, saved)
  const guard = useUnsavedGuard({ dirty: dirty || saving, busy: saving, onDiscard: () => setForm(saved) })
  const slugProblem = useSlugCheck(route.id, form.urlSlug, saved.urlSlug)
  const poolOptions = usePoolOptions(candidates.pools)
  const rules = useEntryRules(accountId)
  const [rulesChanged, setRulesChanged] = useState(false)
  const nameOf = (list: Array<{ id: string; name: string }>, id: string | null) => id ? list.find((item) => item.id === id)?.name ?? '名前を確認できません' : null
  // いま選んでいる物が候補に無い時も、名前を出して選んだまま残す。
  const messages = route.introTemplateId && !candidates.templates.some((item) => item.id === route.introTemplateId)
    ? [{ id: route.introTemplateId, name: route.introTemplateName ?? '名前を確認できません' }, ...candidates.templates] : candidates.templates
  const delivery = !route.isActive ? ['受付を止めているので、このURLからは何も届きません。'] : deliveryLines(
    rules.state === 'ready' ? entrySelections(rules.rules, route.id) : null, form.runAccountFriendAddScenarios,
    { message: nameOf(messages, form.introTemplateId), scenario: nameOf(candidates.scenarios, form.scenarioId), coupon: form.couponEnabled })

  const change = (next: Partial<RouteSettings>, field?: FieldId) => {
    setForm((current) => ({ ...current, ...next }))
    setWarning(false)
    if (field) setFieldErrors((current) => ({ ...current, [field]: '' }))
  }

  const validate = (): boolean => {
    const errors: Partial<Record<FieldId, string>> = {}
    if (!form.name.trim()) errors['route-name'] = '名前を入力してください'
    if (!ROUTE_SLUG_PATTERN.test(form.urlSlug)) errors['route-slug'] = ROUTE_SLUG_FORMAT_MESSAGE
    else if (slugProblem) errors['route-slug'] = slugProblem
    if (form.couponEnabled && !form.couponAssetId) errors['route-coupon'] = '渡すクーポンを選んでください'
    setFieldErrors(errors)
    setError('')
    const first = Object.keys(errors)[0]
    if (first) focusField(first)
    return !first
  }

  const save = async (confirmed = false) => {
    if (!canEdit || saving || conflict.conflict || !validate()) return
    if (!confirmed && deliversNothing(form)) { setWarning(true); return }
    setSaving(true)
    try {
      const { urlSlug, ...settings } = form
      const response = await api.entryRoutes.update(route.id, {
        ...settings,
        ...(urlSlug !== saved.urlSlug ? { urlSlug } : {}),
        expectedUpdatedAt: version,
      })
      if (!active.current) return
      if (!response.success) { setError(response.error ?? '保存できませんでした。通信を確かめて、もう一度お試しください。'); return }
      accept(response.data)
      notifySaved()
    } catch (failure) {
      if (!active.current) return
      if (failure instanceof ApiError && failure.code === 'slug_taken') {
        setFieldErrors({ 'route-slug': ROUTE_SLUG_TAKEN_MESSAGE })
        focusField('route-slug')
        return
      }
      if (isConflictResponse(failure) && failure.code === 'VERSION_CONFLICT') { conflict.mark(); return }
      if (!saveErrors.capture(failure)) setError(withPermissionFailure(failure, describeSaveFailure(failure), 'store'))
    } finally {
      if (active.current) setSaving(false)
    }
  }

  const mainPool = candidates.pools.find((pool) => pool.slug === 'main')
  const showPool = candidates.pools.length > 0 || Boolean(form.poolId)
  const folders = [...new Set([...folderNames, ...(saved.genre ? [saved.genre] : []), ...(form.genre ? [form.genre] : [])])]
  const picker = { size: 'full' as const, clearable: true, placeholder: '選ばない', lockedReason: lock, disabled: !canEdit && !lock, candidatesStatus }
  const text = { lockedReason: lock, disabled: !canEdit && !lock }

  return (
    <SaveErrorScope errors={saveErrors}>
      <div className={styles.form}>
        {conflict.conflict ? <SaveConflictBand title="ほかの人が先にこの友だち追加URLを保存しました" onCompare={conflict.compare} compareBusy={conflict.compareBusy} onReload={conflict.reloadLatest} /> : null}
        <SaveConflictCompareDialog open={conflict.compareOpen} error={conflict.compareError}
          lines={conflict.latest ? routeSettingDifferences(form, routeSettings(conflict.latest), candidates) : null}
          onReload={conflict.reloadLatest} onCancel={conflict.closeCompare} />

        <Card variant="form" gap="normal" aria-labelledby="route-basic">
          <CardHeader size="stacked" titleId="route-basic" title="基本" />
          <SettingsFormRow layout="columns" columns={2} keepColumns>
            <RouteNameField id="route-name" label="名前" {...text} value={form.name} error={fieldErrors['route-name']}
              onChange={(event) => change({ name: event.target.value }, 'route-name')} />
            <Field label="フォルダ" optional>
              <SaveErrorField names={['genre']}><FolderSelect id="route-folder" aria-label="フォルダ" size="full" colors={false}
                value={form.genre ?? ''} onChange={(value) => change({ genre: value || null })}
                {...text} createLockedReason={lock}
                unfiled={{ value: '', label: '未分類' }}
                folders={folders.map((name) => ({ value: name, label: name }))}
                // フォルダは、この経路を保存した時に一緒に作られる。
                onCreate={async (name) => ({ value: name, label: name })} /></SaveErrorField>
            </Field>
          </SettingsFormRow>
          <Field label="URLの末尾" htmlFor="route-slug" required error={fieldErrors['route-slug'] || slugProblem || undefined}
            note="変えても、前のURLと印刷したQRはそのまま使えます。">
            <SaveErrorField names={['urlSlug', 'url_slug']}><AffixedTextField id="route-slug" layout="field" startAdornment={URL_PREFIX} aria-label="URLの末尾"
              {...text} value={form.urlSlug} maxLength={64} autoComplete="off" autoCapitalize="none" spellCheck={false}
              onChange={(event) => change({ urlSlug: event.target.value.trim() }, 'route-slug')} /></SaveErrorField>
          </Field>
          <SettingsFormRow layout="columns" columns={2} keepColumns>
            <Field label="LINEアカウント" readOnly>
              <TextField derived aria-label="LINEアカウント" value={accountName} title={accountName} />
            </Field>
            {showPool ? (
              <Field label="追加先のアカウントグループ">
                <SaveErrorField names={['poolId', 'pool_id']}><EntitySelect id="route-pool" aria-label="追加先のアカウントグループ" size="full" {...text} candidatesStatus={candidatesStatus}
                  value={form.poolId ?? mainPool?.id ?? ''} onChange={(value) => change({ poolId: value || null })} options={poolOptions} /></SaveErrorField>
              </Field>
            ) : null}
          </SettingsFormRow>
        </Card>

        <Card variant="form" gap="normal" aria-labelledby="route-after">
          <CardHeader size="stacked" titleId="route-after" title={ENTRY_DELIVERY_TITLE}
            help={<HelpTip label="この入口から来た人に届くものの説明">変えると、これから友だちになる人に効きます。もう友だちの人には効きません。何も選ばないと、共通のあいさつ・シナリオだけが届きます。</HelpTip>} />
          {candidatesStatus === 'error' ? <ListState density="compact" kind="error" title="候補を読み込めませんでした" onRetry={onRetryCandidates} /> : null}
          <div className={styles.afterRow}>
            <Field label="付けるタグ" optional>
              <SaveErrorField names={['tagId', 'tag_id']}><EntitySelect {...picker} id="route-tag" kind="tag" aria-label="付けるタグ" value={form.tagId ?? ''}
                onChange={(value) => change({ tagId: value || null })}
                options={candidates.tags.map((tag) => ({ ...entityOptionMetadata(tag), value: tag.id, label: tag.name }))} /></SaveErrorField>
            </Field>
            <Field label="最初のメッセージ" optional>
              <SaveErrorField names={['introTemplateId', 'intro_template_id']}><EntitySelect {...picker} id="route-message" kind="template" aria-label="最初のメッセージ" value={form.introTemplateId ?? ''}
                onChange={(value) => change({ introTemplateId: value || null })}
                options={messages.map((template) => ({ ...entityOptionMetadata(template), value: template.id, label: template.name }))} /></SaveErrorField>
            </Field>
            <Field label="始めるシナリオ" optional>
              <SaveErrorField names={['scenarioId', 'scenario_id']}><EntitySelect {...picker} id="route-scenario" kind="scenario" aria-label="始めるシナリオ" value={form.scenarioId ?? ''}
                onChange={(value) => change({ scenarioId: value || null })}
                options={candidates.scenarios.map((scenario) => ({ ...entityOptionMetadata(scenario), value: scenario.id, label: scenario.name }))} /></SaveErrorField>
            </Field>
          </div>
          <SaveErrorField names={['runAccountFriendAddScenarios', 'run_account_friend_add_scenarios']}><Checkbox
            checked={form.runAccountFriendAddScenarios} {...text}
            onCheckedChange={(checked) => change({ runAccountFriendAddScenarios: checked })}
            description={RUN_COMMON_NOTE}
          >{RUN_COMMON_LABEL}</Checkbox></SaveErrorField>
          <Notice tone="info">{delivery.map((line) => <span key={line} className={styles.deliveryLine}>{line}</span>)}</Notice>
          <EntryRulesSection entryId={route.id} rules={rules} runsCommon={form.runAccountFriendAddScenarios} onChanged={() => setRulesChanged(true)} />
        </Card>

        <Card variant="form" gap="normal" aria-label="クーポン">
          <CouponSettings accountId={route.lineAccountId} disabled={saving || (!canEdit && !lock)} lockedReason={lock} error={fieldErrors['route-coupon'] || undefined}
            value={{ couponEnabled: form.couponEnabled, couponAssetId: form.couponAssetId, couponAudience: form.couponAudience }}
            onChange={(next) => change(next, 'route-coupon')} />
        </Card>

        {warning ? <Notice tone="warn" message={NOTHING_DELIVERED_MESSAGE}
          action={<Button onClick={() => save(true)} disabled={saving} busy={saving}>それでも保存する</Button>} /> : null}
        {error ? <Notice tone="danger" role="alert" message={rulesChanged ? `${error} 詳しい決まりの変更は保存できています。残っているのは、この入口の設定だけです。入力は残っています。` : error} onClose={() => setError('')} /> : null}
        <StickyBar actions={<>
          <Button href={LIST_HREF}>キャンセル</Button>
          <PermissionGatedButton allowed={canEdit} variant="primary" busy={saving} disabled={saving || conflict.conflict !== null}
            title={conflict.conflict ? '最新の内容を読み込んでから保存してください' : undefined}
            missingInput={{
              reason: missingInputsReason([{ label: '名前', value: form.name }, { label: 'URLの末尾', value: form.urlSlug }, { label: '渡すクーポン', value: !form.couponEnabled || Boolean(form.couponAssetId) }]),
              onPress: () => { validate() },
            }}
            onClick={() => save()}>保存する</PermissionGatedButton>
        </>} />
        <UnsavedLeaveDialog open={guard.leaveTarget !== null} busy={saving} onConfirm={guard.confirmLeave} onCancel={guard.cancelLeave} />
      </div>
    </SaveErrorScope>
  )
}
