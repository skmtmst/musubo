'use client'

import { useContext, useRef, useState } from 'react'
import type { CreateEntryRouteInput, EntryRoute } from '@line-crm/shared'
import { api, describeSaveFailure } from '@/lib/api'
import { missingInputsReason } from '@/lib/required-input-reason'
import { UnsavedLeaveDialog } from '@/lib/unsaved-leave-dialog'
import { useUnsavedGuard } from '@/lib/use-unsaved-guard'
import { withPermissionFailure } from '@/components/shared/api-error-message'
import Button from '@/components/shared/button'
import Checkbox from '@/components/shared/checkbox'
import EditorSurface from '@/components/shared/editor-surface'
import EntitySelect, { entityOptionMetadata } from '@/components/shared/entity-select'
import { Field } from '@/components/shared/form-controls'
import Notice from '@/components/shared/notice'
import { OverlayDepthContext } from '@/components/shared/overlay-utils'
import { SaveErrorField, SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import { TextField } from '@/components/shared/text-field'
import CouponSettings from './coupon-settings'
import { focusField } from './focus-field'
import RouteNameField from './name-field'
import { NOTHING_DELIVERED_MESSAGE, ROUTE_SLUG_FORMAT_MESSAGE, ROUTE_SLUG_PATTERN, deliversNothing, type RouteCandidates } from './route-form'
import { usePoolOptions } from './use-pool-members'

/**
 * まだ登録していない流入を、友だち追加URLとして登録する窓。登録ずみの経路は詳細で変える。
 * すでに流入があった識別子を渡された時は、数えた分とのつながりを切らないよう変えさせない。
 */
export default function RegisterRouteDialog({ pools, scenarios, templates, tags, existingGenres, initialRefCode, poolMemberNames, accountId, surface, onClose, onSaved }: RouteCandidates & {
  surface?: 'page' | 'dialog' | 'inline'
  existingGenres: string[]
  initialRefCode?: string
  /** 一覧がすでに読んだ、グループごとの所属の名前。渡されたら読み直さない。 */
  poolMemberNames?: Record<string, string[]>
  /** 所属させるLINEアカウント（一覧で選んでいる物）。 */
  accountId?: string | null
  onClose: () => void
  onSaved: (savedRoute: EntryRoute) => void
}) {
  const saveErrors = useSaveFormErrors()
  const poolOptions = usePoolOptions(pools, poolMemberNames)
  const [form, setForm] = useState<CreateEntryRouteInput>(() => ({
    refCode: initialRefCode ?? '', genre: '', name: '', tagId: null,
    poolId: pools.find((pool) => pool.slug === 'main')?.id ?? null,
    scenarioId: null, introTemplateId: null, couponEnabled: false, couponAssetId: null, couponAudience: 'new_friends',
    runAccountFriendAddScenarios: true, redirectUrl: null, isActive: true,
  }))
  const original = useRef(JSON.stringify(form))
  const [saving, setSaving] = useState(false)
  const [warning, setWarning] = useState(false)
  const [error, setError] = useState('')
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const depth = useContext(OverlayDepthContext)
  const guard = useUnsavedGuard({ dirty: JSON.stringify(form) !== original.current || saving, busy: saving, onDiscard: onClose })

  const change = (next: Partial<CreateEntryRouteInput>, field?: string) => {
    setForm((current) => ({ ...current, ...next }))
    setWarning(false)
    if (field) setFieldErrors((current) => ({ ...current, [field]: '' }))
  }
  const validate = () => {
    const errors: Record<string, string> = {}
    if (!form.name.trim()) errors['route-name'] = '流入元の名前を入力してください'
    if (!ROUTE_SLUG_PATTERN.test(form.refCode)) errors['route-ref'] = ROUTE_SLUG_FORMAT_MESSAGE
    if (form.couponEnabled && !form.couponAssetId) errors['route-coupon'] = '渡すクーポンを選んでください'
    setFieldErrors(errors)
    setError('')
    const first = Object.keys(errors)[0]
    if (first) focusField(first)
    return !first
  }
  const save = async (confirmed = false) => {
    if (saving || !validate()) return
    if (!confirmed && deliversNothing(form)) { setWarning(true); return }
    if (!accountId) { setError('LINEアカウントを選んでください（画面上部で選べます）'); return }
    setSaving(true)
    try {
      const response = await api.entryRoutes.create({ ...form, lineAccountId: accountId })
      if (!response.success) { setError(response.error ?? '保存に失敗しました。通信を確かめて、もう一度お試しください。'); return }
      guard.disarm()
      onSaved(response.data)
    } catch (failure) {
      if (!saveErrors.capture(failure)) setError(withPermissionFailure(failure, describeSaveFailure(failure), 'store'))
    } finally {
      setSaving(false)
    }
  }

  const picker = { size: 'full' as const, clearable: true, placeholder: '— 設定なし —', className: 'w-full' }
  return (
    <SaveErrorScope errors={saveErrors}><EditorSurface surface={surface} open title="流入元を作る" busy={saving} error={error || undefined} onCancel={onClose}
      footer={
        <div className="flex justify-end gap-2">
          <Button onClick={onClose} disabled={saving}>キャンセル</Button>
          <Button variant="primary" onClick={() => save()} disabled={saving} busy={saving}
            missingInput={{ reason: missingInputsReason([{ label: '流入元の名前', value: form.name }, { label: 'URLに出る識別子', value: form.refCode }, { label: '渡すクーポン', value: !form.couponEnabled || Boolean(form.couponAssetId) }]), onPress: () => { validate() } }}>作る</Button>
        </div>
      }>
      <div className="space-y-3">
        <Field label="フォルダ（任意）" note="同じ協力会社や媒体を同じフォルダ名にすると、一覧でまとめて管理できます。空欄のまま保存すると未分類になります。">
          <SaveErrorField names={['genre', 'form.genre']}><TextField list="referral-genre-options" value={form.genre ?? ''} maxLength={80} placeholder="例：SNS（空欄なら未分類）"
            // 空文字は保存先が断るので、未分類は null で送る。
            onChange={(event) => change({ genre: event.target.value.trim() ? event.target.value : null })} /></SaveErrorField>
          <datalist id="referral-genre-options">{existingGenres.map((genre) => <option key={genre} value={genre} />)}</datalist>
        </Field>
        <RouteNameField id="route-name" error={fieldErrors['route-name']} value={form.name} names={['name', 'form.name']} placeholder="例：Instagram プロフィール"
          onChange={(event) => change({ name: event.target.value }, 'route-name')} />
        <Field label="URLに出る識別子" htmlFor="route-ref" error={fieldErrors['route-ref']}>
          <SaveErrorField names={['refCode', 'form.refCode', 'ref_code', 'form.ref_code']}><TextField value={form.refCode} disabled={Boolean(initialRefCode)} placeholder="例：youtube"
            aria-describedby={initialRefCode ? 'route-ref-lock-reason' : undefined}
            onChange={(event) => change({ refCode: event.target.value }, 'route-ref')} /></SaveErrorField>
          {initialRefCode ? <p id="route-ref-lock-reason" className="text-ink-faint mt-1 text-xs">既に流入があった識別子を登録中のため、URLに出る識別子は変更できません。</p> : null}
        </Field>
        <Field label="自動付与タグ（任意）" note="友だち追加時にこのタグを自動付与します。タグ未作成の場合は先にタグを作成してください。">
          <SaveErrorField names={['tagId', 'form.tagId', 'tag_id', 'form.tag_id']}><EntitySelect {...picker} kind="tag" aria-label="自動付与タグ（任意）" value={form.tagId ?? ''}
            onChange={(next) => change({ tagId: next || null })}
            options={tags.map((tag) => ({ ...entityOptionMetadata(tag), value: tag.id, label: tag.name }))} /></SaveErrorField>
        </Field>
        <Field label="追加先のアカウントグループ">
          <SaveErrorField names={['poolId', 'form.poolId', 'pool_id', 'form.pool_id']}><EntitySelect aria-label="追加先のアカウントグループ" size="full" value={form.poolId ?? ''}
            onChange={(next) => change({ poolId: next || null })} options={poolOptions} /></SaveErrorField>
        </Field>
        <Field label="起動シナリオ（任意）">
          <SaveErrorField names={['scenarioId', 'form.scenarioId', 'scenario_id', 'form.scenario_id']}><EntitySelect {...picker} kind="scenario" aria-label="起動シナリオ（任意）" value={form.scenarioId ?? ''}
            onChange={(next) => change({ scenarioId: next || null })}
            options={scenarios.map((scenario) => ({ ...entityOptionMetadata(scenario), value: scenario.id, label: scenario.name }))} /></SaveErrorField>
        </Field>
        <Field label="追加直後に送るテンプレート（任意）">
          <SaveErrorField names={['introTemplateId', 'form.introTemplateId', 'intro_template_id', 'form.intro_template_id']}><EntitySelect {...picker} kind="template" aria-label="追加直後に送るテンプレート（任意）" value={form.introTemplateId ?? ''}
            onChange={(next) => change({ introTemplateId: next || null })}
            options={templates.map((template) => ({ ...entityOptionMetadata(template), value: template.id, label: template.name }))} /></SaveErrorField>
        </Field>
        <SaveErrorField names={['runAccountFriendAddScenarios', 'form.runAccountFriendAddScenarios', 'run_account_friend_add_scenarios', 'form.run_account_friend_add_scenarios']}><Checkbox
          checked={form.runAccountFriendAddScenarios ?? true} onCheckedChange={(checked) => change({ runAccountFriendAddScenarios: checked })}
          description="外すと、お店の友だち追加時のシナリオを使わず、このリンクの設定だけを実行します。">お店の友だち追加時のシナリオも実行する</Checkbox></SaveErrorField>
        {warning ? <Notice tone="warn" message={NOTHING_DELIVERED_MESSAGE}
          action={<Button onClick={() => save(true)} disabled={saving} busy={saving} busyLabel="処理中…">それでも保存する</Button>} /> : null}
      </div>
      <CouponSettings error={fieldErrors['route-coupon']} accountId={accountId} disabled={saving}
        value={{ couponEnabled: form.couponEnabled ?? false, couponAssetId: form.couponAssetId ?? null, couponAudience: form.couponAudience ?? 'new_friends' }}
        onChange={(next) => change(next, 'route-coupon')} />
    </EditorSurface>
    <OverlayDepthContext.Provider value={depth + 2}>
      <UnsavedLeaveDialog open={guard.leaveTarget !== null} busy={saving} onConfirm={guard.confirmLeave} onCancel={guard.cancelLeave} />
    </OverlayDepthContext.Provider></SaveErrorScope>
  )
}
