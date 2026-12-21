// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import BranchEditors, { updateBranchStep } from './branch-editor'
import type { CommonActionResources, CommonActionStep } from '@/lib/api'

afterEach(cleanup)

const resources = { tags: [], commonActions: [], scenarios: [], templates: [], webhooks: [], richMenus: [] } as unknown as CommonActionResources

describe('分岐内の未知の手順', () => {
  it.each(['future_step', 'toString', 'constructor', '__proto__'])('%s を表示し、別の編集でも保存値を保つ', (type) => {
    const unknown = { id: 'unknown', type, params: { future: { value: 42 } }, onFailure: 'stop' }
    const branch = { id: 'branch', type: 'branch', params: { condition: { operator: 'AND', rules: [{ type: 'tag_exists', value: '' }] }, then: [unknown], else: [unknown] }, onFailure: 'stop' } as unknown as CommonActionStep
    const onUpdate = vi.fn()
    render(<BranchEditors steps={[branch]} resources={resources} onUpdate={onUpdate} onRemove={vi.fn()} />)
    expect(screen.getAllByText(/この手順の種類は表示できません/).length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: '条件を足す' }))
    const updated = updateBranchStep(branch, onUpdate.mock.calls[0][1])
    expect(updated.params.then).toEqual([unknown])
    expect(updated.params.else).toEqual([unknown])
  })
})

it('同じ側の手順を追加・削除しても未知の手順を保つ', () => {
  const unknown = { id: 'unknown', type: 'future_step', params: { extra: 42 }, onFailure: 'stop' }
  const known = { id: 'known', type: 'common_action', params: { commonActionId: 'x' }, onFailure: 'stop' }
  const added = { id: 'added', type: 'common_action', params: { commonActionId: 'y' }, onFailure: 'stop' }
  const branch = { id: 'branch', type: 'branch', params: { condition: { operator: 'AND', rules: [] }, then: [unknown, known], else: [unknown] }, onFailure: 'stop' } as unknown as CommonActionStep
  const withAdded = updateBranchStep(branch, { kind: 'sideSet', side: 'then', steps: [unknown, known, added] as CommonActionStep[] })
  const withRemoved = updateBranchStep(withAdded, { kind: 'sideSet', side: 'then', steps: [unknown, added] as CommonActionStep[] })
  expect(withRemoved.params.then).toEqual([unknown, added])
  expect(withRemoved.params.else).toEqual([unknown])
})

it('未知の条件の種類を決まった案内で示す', () => {
  const branch = { id: 'branch', type: 'branch', params: { condition: { operator: 'AND', rules: [{ type: 'future_rule', value: 'x' }] }, then: [], else: [] }, onFailure: 'stop' } as unknown as CommonActionStep
  render(<BranchEditors steps={[branch]} resources={resources} onUpdate={vi.fn()} onRemove={vi.fn()} />)
  expect(screen.getByText(/この条件の種類は表示できません/)).toBeTruthy()
})
