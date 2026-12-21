'use client'
import { useEffect, useRef, useState } from 'react'
import type { QuestionChoiceAction } from '@line-crm/shared'
import InlineActionList, { useActionOptions } from '@/components/auto-replies/inline-action-list'
import { readInlineActions, toActionPayload } from '@/components/auto-replies/draft-fields'
import { Field } from '@/components/shared/form-controls'
/** 他の編集画面と同じ候補・並べ替え・失敗時の扱いを使う。 */
export default function QuestionChoiceActions({ value, onChange }: { value: QuestionChoiceAction[]; onChange: (next: QuestionChoiceAction[]) => void }) {
  const options = useActionOptions()
  const [actions, setActions] = useState(() => readInlineActions(value))
  const currentValue = useRef(value)
  useEffect(() => {
    if (currentValue.current === value) return
    currentValue.current = value
    setActions(readInlineActions(value))
  }, [value])
  return <Field label="押したあとに行うこと" required><InlineActionList {...options} actions={actions}
    onChange={next => {
      const payload = next.map(action => toActionPayload(action) as QuestionChoiceAction)
      currentValue.current = payload
      setActions(next)
      onChange(payload)
    }} /></Field>
}
