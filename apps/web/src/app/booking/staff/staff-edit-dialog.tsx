'use client'

/*
 * 予約スタッフの作成・編集の窓。管理画面 一覧（staff/page.tsx）と V8 予約設定の
 * 担当スタッフタブ（menus/settings-v8.tsx）の両方から使う。
 * 見た目・入力検査（parseBookingStaffInput）・紐づけ候補の取り方は変えない。
 */
import { describeApiFailure } from '@/components/shared/api-error-message'
import EntitySelect, { entityOptionMetadata } from '@/components/shared/entity-select'
import { useEffect, useState } from 'react'
import { BOOKING_STAFF_LIMITS, parseBookingStaffInput, type StaffMember } from '@line-crm/shared'
import ImageUploader from '@/components/shared/image-uploader'

import Dialog, { DialogColumns } from '@/components/shared/dialog'
import { DialogFormRow } from '@/components/shared/dialog-form-row'
import { Field } from '@/components/shared/form-controls'
import { SaveErrorField, SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import Checkbox from '@/components/shared/checkbox'
import { api, type BookingStaff } from '@/lib/api'
import { TextField as SharedTextField, TextArea as SharedTextArea } from '@/components/shared/text-field'


export function StaffEditModal({
  staff,
  onSave,
  onClose,
}: {
  staff: Partial<BookingStaff>
  onSave: (s: Partial<BookingStaff>) => Promise<void>
  onClose: () => void
}) {
  const [form, setForm] = useState<Partial<BookingStaff>>(staff)
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [retry, setRetry] = useState(false)
  const saveErrors = useSaveFormErrors()
  for (const [key, label] of [['name', '内部名（管理用）'], ['display_name', '表示名']] as const) {
    saveErrors.define(key, label, () => {
      const parsed = parseBookingStaffInput({ [key]: form[key] ?? '' }, 'update')
      return parsed.ok ? null : parsed.error
    }, { required: true })
  }
  // N-411 本人勤務: 予約スタッフをログインユーザーへ紐づけるための一覧。
  const [members, setMembers] = useState<StaffMember[]>([])

  useEffect(() => {
    let cancelled = false
    api.staff.list()
      .then((res) => {
        if (!cancelled && res.success) setMembers(res.data.filter((m) => m.isActive))
      })
      .catch(() => { /* 一覧が取れなくても紐づけ以外の編集は続けられる */ })
    return () => { cancelled = true }
  }, [])

  function set<K extends keyof BookingStaff>(k: K, v: BookingStaff[K]) {
    setForm((prev) => ({ ...prev, [k]: v }))
    if (!retry) setErr(null)
  }

  async function submit() {
    if (saving) return
    setErr(null)
    setRetry(false)
    if (saveErrors.submit().length) {
      setErr('保存できません。入力内容を確認してください。')
      return
    }
    const parsed = parseBookingStaffInput(form, form.id ? 'update' : 'create')
    if (!parsed.ok) {
      const shownAtField = saveErrors.apply({ [parsed.field]: parsed.error })
      // 欄の横に出せない理由だけ、窓の案内に残す。
      setErr(shownAtField ? '保存できません。入力内容を確認してください。' : parsed.error)
      return
    }
    setSaving(true)
    try {
      await onSave(form.id ? { id: form.id, ...parsed.value } : parsed.value)
    } catch (e) {
      saveErrors.capture(e)
      setErr(describeApiFailure(e, '保存'))
      setRetry(true)
    } finally {
      setSaving(false)
    }
  }

  return (
    <SaveErrorScope errors={saveErrors}>
      <Dialog
        open
        contentLayout="form"
        designWidth={960}
        title={form.id ? 'スタッフ編集' : '新規スタッフ'}
        onCancel={onClose}
        onConfirm={() => void submit()}
        confirmLabel="保存する"
        busy={saving}
        busyLabel="保存中…"
        error={err ?? undefined}
        confirmRetry={retry}
      >
        <DialogColumns summary={<DialogFormRow>
          <Field label="内部名（管理用）" required>
            <SaveErrorField names={["name", "form.name"]}><SharedTextField
              type="text"
              value={form.name ?? ''}
              onChange={(e) => set('name', e.target.value)}
              maxLength={BOOKING_STAFF_LIMITS.name}
              className="w-full"
              placeholder="例: yamada-taro"
            /></SaveErrorField>
          </Field>
          <Field label="表示名" required>
            <SaveErrorField names={["display_name", "form.display_name"]}><SharedTextField
              type="text"
              value={form.display_name ?? ''}
              onChange={(e) => set('display_name', e.target.value)}
              maxLength={BOOKING_STAFF_LIMITS.displayName}
              className="w-full"
              placeholder="顧客に表示される名前"
            /></SaveErrorField>
          </Field>
          <Field label="役職">
            <SaveErrorField names={["role", "form.role"]}><SharedTextField
              type="text"
              value={form.role ?? ''}
              onChange={(e) => set('role', e.target.value)}
              maxLength={BOOKING_STAFF_LIMITS.role}
              className="w-full"
              placeholder="例: トップスタイリスト"
            /></SaveErrorField>
          </Field>
          <Field label="紹介文">
            <SaveErrorField names={["bio", "form.bio"]}><SharedTextArea
              value={form.bio ?? ''}
              onChange={(e) => set('bio', e.target.value)}
              maxLength={BOOKING_STAFF_LIMITS.bio}
              className="w-full resize-y"
              rows={2}
            /></SaveErrorField>
          </Field>
          <Field label="並び順">
            <SaveErrorField names={["sort_order", "form.sort_order"]}><SharedTextField
              type="number"
              value={form.sort_order ?? 0}
              onChange={(e) => set('sort_order', Number(e.target.value))}
              min={BOOKING_STAFF_LIMITS.sortOrderMin}
              max={BOOKING_STAFF_LIMITS.sortOrderMax}
              step={1}
              className="w-full tabular-nums"
            /></SaveErrorField>
          </Field>
        </DialogFormRow>}>
          <DialogFormRow>
            <ImageUploader
              mode="url"
              value={form.profile_image_url ? { mode: 'url', url: form.profile_image_url } : null}
              onChange={(v) => set('profile_image_url', v?.mode === 'url' ? v.url : '')}
              label="プロフィール画像"
            />
            <p className="text-ink-faint text-xs">
              http:// または https:// で始まるURLを入力してください。
            </p>
            <SaveErrorField names={["is_designation_optional", "form.is_designation_optional"]}><Checkbox
              checked={Boolean(form.is_designation_optional)}
              onCheckedChange={(checked) => set('is_designation_optional', checked ? 1 : 0)}
            >「指名なし」枠（仮想スタッフ）</Checkbox></SaveErrorField>
            <SaveErrorField names={["is_active", "form.is_active"]}><Checkbox
              checked={Boolean(form.is_active)}
              onCheckedChange={(checked) => set('is_active', checked ? 1 : 0)}
            >有効（顧客に表示する）</Checkbox></SaveErrorField>
            <Field label="ログインユーザー（本人の勤務）">
              <SaveErrorField names={["staff_member_id", "form.staff_member_id"]}><EntitySelect
                aria-label="ログインユーザーとの紐づけ"
                size="full"
                value={form.staff_member_id ?? ''}
                onChange={(v) => set('staff_member_id', v || null)}
                options={[
                  { value: '', label: '紐づけない' },
                  ...members.map((m) => ({ ...entityOptionMetadata(m), value: m.id, label: `${m.name}${m.email ? `（${m.email}）` : ''}` })),
                ]}
              /></SaveErrorField>
              <span className="text-ink-faint mt-1 block text-xs">
                紐づけると、そのログインユーザーが「本人の勤務」としてこの担当者のシフト・休憩・外部連携を管理できます。
              </span>
            </Field>
          </DialogFormRow>
        </DialogColumns>
      </Dialog>
    </SaveErrorScope>
  )
}

export const EMPTY_STAFF: Partial<BookingStaff> = {
  name: '',
  display_name: '',
  role: '',
  profile_image_url: '',
  bio: '',
  sort_order: 0,
  is_designation_optional: 0,
  is_active: 1,
}
