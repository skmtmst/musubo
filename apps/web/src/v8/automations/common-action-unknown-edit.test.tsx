// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import CommonActionEditor from '@/components/automations/common-action-editor'
import type { CommonActionResources, CommonActionStep } from '@/lib/api'

const resources = { tags: [], scenarios: [], templates: [], webhooks: [], richMenus: [], commonActions: [] } as unknown as CommonActionResources
afterEach(cleanup)
it.each(['future_step', 'toString', 'constructor', '__proto__'])('編集時の未知の種類 %s は案内し勝手に変えない', type => {
  const unknown = { id: 'unknown', type, params: { future: 42, tagId: 'x' }, onFailure: 'stop' } as unknown as CommonActionStep
  const onChange = vi.fn()
  render(<CommonActionEditor value={[unknown]} resources={resources} onChange={onChange} />)
  fireEvent.click(screen.getByRole('button', { name: 'この手順の種類は表示できません' }))
  expect(screen.getAllByText('この手順の種類は表示できません').length).toBeGreaterThan(0)
  expect(screen.queryByLabelText('失敗したとき')).toBeNull()
  expect(onChange).not.toHaveBeenCalled()
})
