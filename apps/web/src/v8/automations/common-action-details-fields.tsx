import { useId } from 'react'
import { Field } from '@/components/shared/form-controls'
import { TextArea, TextField } from '@/components/shared/text-field'
import { SaveErrorField } from '@/components/shared/save-form-errors'
import FormSection from '@/components/shared/form-section'

/** 作成・編集で同じ名前と説明を扱う。保存処理と版の扱いは呼ぶ側に残す。 */
export default function CommonActionDetailsFields({ name, description, onNameChange, onDescriptionChange, nameId, nameError, descriptionMaxLength }: {
  name: string; description: string; onNameChange: (value: string) => void; onDescriptionChange: (value: string) => void
  nameId?: string; nameError?: string; descriptionMaxLength?: number
}) {
  const id = useId()
  return <FormSection title="名前と説明" id={`${id}-details`}>
    <Field label="共通アクション名" htmlFor={nameId} required error={nameError}>
      <SaveErrorField names={['name']}><TextField id={nameId} value={name} maxLength={120} placeholder="例：購入のお礼" onChange={event => onNameChange(event.target.value)} /></SaveErrorField>
    </Field>
    <Field label="説明"><SaveErrorField names={['description']}><TextArea value={description} rows={3} maxLength={descriptionMaxLength} placeholder="使う場面や目的を書きます" onChange={event => onDescriptionChange(event.target.value)} /></SaveErrorField></Field>
  </FormSection>
}
