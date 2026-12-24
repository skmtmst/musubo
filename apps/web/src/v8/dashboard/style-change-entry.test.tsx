// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { FirstStepsCard, summarizeFirstSteps } from './first-steps'
import { FirstRunPopup } from './first-run-popup'
import { buildStepsFromApi } from '@/v8/settings/getting-started/steps'

afterEach(cleanup)
const summary = () => summarizeFirstSteps(buildStepsFromApi(['accounts', 'featureSet', 'attributes', 'friendAdd', 'scenario', 'firstMessage'].map(key => ({ key, state: key === 'accounts' ? 'done' : 'todo', href: '/getting-started', reason: null })) as Parameters<typeof buildStepsFromApi>[0]), 'restaurant')
const entry = <span data-testid="style-entry">使い方：飲食店</span>

it('はじめにやることのカードは、見出しの行の右・「畳む」の左にスタイルの入口を置く', () => {
  render(<FirstStepsCard summary={summary()} folded={false} onToggle={() => {}} styleEntry={entry} />)
  const slot = screen.getByTestId('style-entry')
  const head = screen.getByRole('heading', { name: 'はじめにやること' }).parentElement!
  expect(head.contains(slot)).toBe(true)
  const fold = screen.getByRole('button', { name: /畳む/ })
  expect(head.contains(fold)).toBe(true)
  expect(slot.compareDocumentPosition(fold) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(screen.getByRole('progressbar').compareDocumentPosition(slot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})

it('はじめの設定のポップアップは、題の下の説明のさらに下にスタイルの入口を置く', () => {
  render(<FirstRunPopup summary={summary()} onStartGuide={() => {}} onClose={() => {}} styleEntry={entry} />)
  const dialog = screen.getByRole('dialog', { name: 'はじめの設定を始めましょう' })
  const slot = screen.getByTestId('style-entry')
  expect(dialog.contains(slot)).toBe(true)
  const lead = screen.getByText('上から順に進めると、LINEで予約を受け付けられるようになります。')
  expect(lead.compareDocumentPosition(slot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(slot.compareDocumentPosition(dialog.querySelector('[data-first-run-rows]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})
