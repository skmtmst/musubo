// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const push = vi.fn()
const stableRouter = { push, replace: vi.fn() }
vi.mock('next/navigation', () => ({ useRouter: () => stableRouter }))

import { PhoneV8, ReminderV8Stepper, SummaryCardV8, WizardFooterV8 } from '@/v8/reminders/ui'

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('リマインダ表示部品の共通部品連携', () => {
  it('手順・設定要約・LINE見本・フッター操作を共通部品ベースで描画する', () => {
    render(React.createElement(ReminderV8Stepper, { current: 'messages', reminderId: 'rem-1' }))
    expect(screen.getByRole('navigation', { name: 'リマインダを作る手順' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /基本設定/ }))
    expect(push).toHaveBeenCalledWith('/reminders/edit?id=rem-1&stage=basics')

    cleanup()
    render(React.createElement(SummaryCardV8, {
      rows: [{ key: '対象者', value: '全員' }, { key: '止める条件', value: '予約取消', danger: true }],
    }))
    expect(document.body.textContent).toContain('設定内容')
    expect(document.body.textContent).toContain('対象者')
    expect(document.body.textContent).toContain('予約取消')

    cleanup()
    render(React.createElement(PhoneV8, {
      accountName: '本店公式',
      chip: '1日前',
      message: '明日お待ちしています',
      hasSampledBody: true,
    }))
    expect(document.body.textContent).toContain('LINEでの見え方')
    expect(document.body.textContent).toContain('本店公式')
    expect(document.body.textContent).toContain('1日前')
    expect(document.body.textContent).toContain('明日お待ちしています')

    cleanup()
    const onNext = vi.fn()
    render(React.createElement(WizardFooterV8, {
      onCancel: vi.fn(),
      onDraft: vi.fn(),
      nextLabel: '次へ進む',
      onNext,
    }))
    fireEvent.click(screen.getByRole('button', { name: '次へ進む' }))
    expect(onNext).toHaveBeenCalledTimes(1)
  })
})
