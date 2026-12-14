import type { ComponentProps } from 'react'
import { Field } from '@/components/shared/form-controls'
import { TextField } from '@/components/shared/text-field'
import { SaveErrorField } from '@/components/shared/save-form-errors'

/** 作成と編集で同じ項目名・必須の札・入力幅を持つ。 */
export default function ConversionNameField({ error, names = ['name'], ...input }: ComponentProps<typeof TextField> & { error?: string; names?: string[] }) {
  return <Field label="名前" htmlFor={input.id} required error={error}><SaveErrorField names={names}><TextField {...input} maxLength={120} /></SaveErrorField></Field>
}
