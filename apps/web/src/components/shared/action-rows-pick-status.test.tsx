// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'acc-1' }) }))
vi.mock('@/lib/use-feature-visibility', () => ({ useFeatureVisibility: () => ({ enabled: () => true }) }))

import InlineActionRowsV8 from './action-rows'
import type { InlineAction } from '../auto-replies/draft-fields'

afterEach(cleanup)

const action: InlineAction = { key: 'k1', actionType: 'support_mark', config: { markId: 'mk-1' }, onFailure: 'continue' }
const base = { tags: [], fields: [], marks: [], scenarios: [], vars: [] }
const open = () => fireEvent.click(document.querySelector<HTMLButtonElement>('button[data-action-name]')!)
const markField = () => [...document.querySelectorAll<HTMLElement>('[data-entity-picker-field]')].find((el) => el.querySelector('[aria-label="対応マーク"]') || el.textContent?.includes('対応マーク'))

it('候補の一部を読み込めなかった時は、選んである対応マークを赤くせず、読み込めなかったと出す', () => {
  render(<InlineActionRowsV8 actions={[action]} onChange={() => {}} {...base} targetsError="選ぶ候補の一部を読み込めませんでした。" />)
  open()
  expect(markField()?.textContent).toContain('対応マークを読み込めませんでした')
  expect(markField()?.querySelector('[aria-invalid="true"]')).toBeNull()
  expect(screen.getByText('選ぶ候補の一部を読み込めませんでした。')).toBeTruthy()
})

it('候補を読み込んで見つからない時は、選び直しを求める', () => {
  render(<InlineActionRowsV8 actions={[action]} onChange={() => {}} {...base} />)
  open()
  expect(markField()?.textContent).toContain('対応マークは今は選べません')
})
