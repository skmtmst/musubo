// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EMPTY_FORM, type WizardForm } from './wizard-model'
import { WizardConfirmStep } from './wizard-confirm-step'

beforeEach(() => {
  vi.resetAllMocks()
})

afterEach(() => {
  cleanup()
})

const emptyOptions = {
  tags: [],
  fields: [],
  marks: [],
  scenarios: [],
  vars: [],
}

describe('auto-replies/edit/wizard-confirm-step ガード', () => {
  it('待ち時間・連投抑止が不正値や未設定でも壊れた文字列を出さず、安全な要約を表示する', () => {
    const form: WizardForm = {
      ...EMPTY_FORM,
      replyDelaySeconds: 'Infinity',
      cooldownOn: true,
      cooldownMinutes: 'abc',
      actions: null as unknown as WizardForm['actions'],
    }
    render(
      <WizardConfirmStep
        actionOptions={emptyOptions}
        effectiveKeywords={[]}
        folders={[]}
        form={form}
        goToStep={vi.fn()}
        myPositionLabel="1番目"
        selectedTemplate={null}
        thisRuleName="テストルール"
      />,
    )
    expect(screen.queryByText('有効にする前の確認')).toBeNull()
    expect(screen.queryByText(/Infinity|NaN|同じ人へはabc分/)).toBeNull()
    expect(screen.getByText(/すぐ返す/)).toBeTruthy()
    expect(screen.getByText(/同じ人へは間をあける（時間未設定）/)).toBeTruthy()
  })
})
