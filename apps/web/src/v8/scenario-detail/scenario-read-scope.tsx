'use client'

import { Field } from '@/components/shared/form-controls'
import EntitySelect from '@/components/shared/entity-select'

/** 共通シナリオの試算・記録だけを、明示的に選んだ店で読む。 */
export function ScenarioReadScope({ accounts, value, onChange }: {
  accounts: readonly { id: string; name: string }[]
  value: string
  onChange: (value: string) => void
}) {
  return <Field label="どの店で見るか" htmlFor="scenario-read-account" optional={false} note={value ? '試算と記録の表示だけを切り替えます。' : '店を選ぶと試算と記録が出ます'}>
    <EntitySelect noun="店" id="scenario-read-account" aria-label="どの店で見るか" size="full" value={value} onChange={onChange}
      options={[{ value: '', label: '店を選んでください' }, ...accounts.map(account => ({ value: account.id, label: account.name }))]} />
  </Field>
}
