// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { AccountStyle } from '@line-crm/shared'
import { FirstRunPopup } from './first-run-popup'
import { summarizeFirstSteps } from './first-steps'
import { buildStepsFromApi, stepsForStyle } from '@/v8/settings/getting-started/steps'

afterEach(cleanup)

const baseSteps = buildStepsFromApi(
  ['accounts', 'featureSet', 'attributes', 'friendAdd', 'scenario', 'firstMessage'].map((key) => ({
    key,
    state: key === 'accounts' ? 'done' : 'todo',
    href: '/getting-started',
    reason: null,
  })) as Parameters<typeof buildStepsFromApi>[0],
)

function summaryFor(style: AccountStyle) {
  return summarizeFirstSteps(stepsForStyle(baseSteps, style), style)
}

describe('FirstRunPopup のスタイル別案内文', () => {
  it.each([
    ['ec', '上から順に進めると、ストアとつないで注文の案内やLINE配信を始められるようになります。', false],
    ['standard', '上から順に進めると、LINEで配信やお問い合わせ対応を始められるようになります。', false],
    ['restaurant', '上から順に進めると、LINEで予約を受け付けられるようになります。', true],
    ['salon', '上から順に進めると、LINEで予約を受け付けられるようになります。', true],
    ['hotel', '上から順に進めると、LINEで予約を受け付けられるようになります。', true],
    ['lesson', '上から順に進めると、LINEでクラスの予約を受け付けられるようになります。', true],
    ['consult', '上から順に進めると、LINEで面談の予約を受け付けられるようになります。', true],
  ] as const)('スタイル %s に合う案内文を表示する', (style, expectedLead, mentionsBooking) => {
    render(<FirstRunPopup summary={summaryFor(style)} style={style} onStartGuide={() => {}} onClose={() => {}} />)
    const dialog = screen.getByRole('dialog', { name: 'はじめの設定を始めましょう' })
    expect(dialog.textContent).toContain(expectedLead)
    if (!mentionsBooking) {
      expect(dialog.textContent).not.toContain('予約を受け付けられるようになります')
    }
  })
})
