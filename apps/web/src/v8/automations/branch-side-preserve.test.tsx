// @vitest-environment happy-dom
import React, { useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { CommonActionResources, CommonActionStep } from '@/lib/api'
import BranchEditors, { updateBranchStep } from './branch-editor'

vi.mock('@/components/automations/branch-action-list', () => ({ default: ({ value, label, onChange }: { value: CommonActionStep[]; label: string; onChange: (value: CommonActionStep[]) => void }) => <>
  <button onClick={() => onChange([...value, { id: 'new', type: 'common_action', params: {}, onFailure: 'stop' }])}>{label}に追加</button>
  <button onClick={() => onChange(value.filter(item => item.id !== 'known'))}>{label}から既知を外す</button>
</> }))
afterEach(cleanup)
it('分岐の同じ側を追加・削除しても未知の手順を保持する', () => {
  const unknown = { id: 'unknown', type: 'future_step', params: { future: 42 }, onFailure: 'stop' }
  const known = { id: 'known', type: 'common_action', params: {}, onFailure: 'stop' }
  const initial = { id: 'branch', type: 'branch', params: { condition: { operator: 'AND', rules: [] }, then: [unknown, known], else: [unknown] }, onFailure: 'stop' } as unknown as CommonActionStep
  const resources = { tags: [], commonActions: [] } as unknown as CommonActionResources
  let current = initial
  function Host() {
    const [step, setStep] = useState(initial)
    current = step
    return <BranchEditors steps={[step]} resources={resources} onUpdate={(_, patch) => setStep(s => updateBranchStep(s, patch))} onRemove={() => {}} />
  }
  render(<Host />)
  fireEvent.click(screen.getByRole('button', { name: '当てはまるときに追加' }))
  fireEvent.click(screen.getByRole('button', { name: '当てはまるときから既知を外す' }))
  expect(current.params.then).toEqual([unknown, expect.objectContaining({ id: 'new' })])
  expect(current.params.else).toEqual([unknown])
})
