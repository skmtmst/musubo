import { emptyLayout, layoutToFields, normalizeLayout, type FormLayout } from '@line-crm/shared'
import type { FormDefinition } from '@/lib/hq-templates-api'

export type HqFormEditorValue = {
  name: string
  description: string
  layout: FormLayout
  onSubmitTagId: string
  onSubmitScenarioId: string
  saveToMetadata: boolean
}

export function hqFormDefinitionToEditor(definition: FormDefinition): HqFormEditorValue {
  const layout = definition.form.layout == null ? null : normalizeLayout(definition.form.layout)
  return {
    name: definition.form.name,
    description: definition.form.description ?? '',
    layout: layout ?? emptyLayout(),
    onSubmitTagId: definition.form.on_submit_tag_id ?? '',
    onSubmitScenarioId: definition.form.on_submit_scenario_id ?? '',
    saveToMetadata: definition.form.save_to_metadata !== false,
  }
}

export const HQ_FORM_FIELD_REF_PATTERN = /^field_ref:([A-Za-z0-9_-]{1,128})$/

export function isHqFormFieldReference(value: unknown): value is string {
  return typeof value === 'string' && HQ_FORM_FIELD_REF_PATTERN.test(value.trim())
}

export function hqFormEditorToDefinition(value: HqFormEditorValue): FormDefinition {
  const layout = normalizeLayout(value.layout)
  if (!layout) throw new Error('フォームのレイアウトが壊れています。')
  const referenceError = hqFormPortableReferenceError({ ...value, layout })
  if (referenceError) throw new Error(referenceError)
  return {
    schemaVersion: 1,
    form: {
      name: value.name.trim(),
      description: value.description.trim() || null,
      fields: layoutToFields(layout).map(field => ({
        name: field.name,
        label: field.label,
        type: field.type as FormDefinition['form']['fields'][number]['type'],
        required: field.required,
        options: field.options,
        placeholder: field.placeholder ?? null,
        description: field.description ?? null,
      })),
      layout,
      on_submit_tag_id: value.onSubmitTagId || null,
      on_submit_scenario_id: value.onSubmitScenarioId || null,
      save_to_metadata: value.saveToMetadata,
    },
  }
}

/**
 * The Worker performs the same fail-closed validation. Keeping this check in the
 * editor gives the operator a useful error before a preflight is created.
 */
export function hqFormPortableReferenceError(value: HqFormEditorValue): string | null {
  const unsupportedMessage = '店舗固有の友だち情報・テンプレート・リマインダ・画像はひな形へ保存できません。配布先で設定してください。'
  const alwaysUnsupportedKeys = new Set([
    'templateId', 'reminderId', 'backgroundImageUrl',
  ])
  const singleFieldReferenceKeys = new Set([
    'friendFieldId', 'choiceFriendFieldId', 'fieldId',
  ])
  const visit = (item: unknown): string | null => {
    if (Array.isArray(item)) {
      for (const child of item) { const error = visit(child); if (error) return error }
      return null
    }
    if (!item || typeof item !== 'object') return null
    for (const [key, child] of Object.entries(item as Record<string, unknown>)) {
      if (alwaysUnsupportedKeys.has(key) && child != null && child !== '' && !(Array.isArray(child) && child.length === 0)) {
        return unsupportedMessage
      }
      if (key === 'friendFieldIds' && child != null && !(Array.isArray(child) && child.length === 0)) {
        if (!Array.isArray(child) || child.some((entry) => !isHqFormFieldReference(entry))) return unsupportedMessage
      }
      if (singleFieldReferenceKeys.has(key) && child != null && child !== '') {
        if (!isHqFormFieldReference(child)) return unsupportedMessage
      }
      const error = visit(child)
      if (error) return error
    }
    return null
  }
  return visit(value.layout)
}
