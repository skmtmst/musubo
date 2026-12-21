import type { ComponentProps } from 'react'
import { Field } from '@/components/shared/form-controls'
import { TextField } from '@/components/shared/text-field'
import { SaveErrorField } from '@/components/shared/save-form-errors'

/** 作成・編集で同じ送り先を入力する。鍵の発行と送る条件は別の保存単位に残す。 */
export default function DestinationFields({ name, url, nameError, urlError }: {
  name: ComponentProps<typeof TextField>; url: ComponentProps<typeof TextField>; nameError?: string; urlError?: string
}) {
  return <>
    <Field label="名前" htmlFor={name.id} required error={nameError}><SaveErrorField names={['name']}><TextField {...name} /></SaveErrorField></Field>
    <Field label="送り先のURL" htmlFor={url.id} required error={urlError} note="https:// のみです。"><SaveErrorField names={['url']}><TextField {...url} type="url" /></SaveErrorField></Field>
  </>
}
