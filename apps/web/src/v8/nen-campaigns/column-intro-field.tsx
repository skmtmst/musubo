import { Field } from '@/components/shared/form-controls'
import { SaveErrorField } from '@/components/shared/save-form-errors'
import { TextArea } from '@/components/shared/text-field'

/** コラムの各入口で、紹介文の入力とエラー表示の口をそろえる。保存単位は呼び出し側が持つ。 */
export default function ColumnIntroField({ label, value, onChange, readOnly, errorNames }: {
  label: string; value: string; onChange: (value: string) => void; readOnly: boolean; errorNames: string[]
}) {
  return <Field label={label}>
    <SaveErrorField names={errorNames}><TextArea rows={3} aria-label={label} value={value} maxLength={1500} readOnly={readOnly} onChange={event => onChange(event.target.value)} /></SaveErrorField>
  </Field>
}
