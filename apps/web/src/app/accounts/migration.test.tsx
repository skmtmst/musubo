// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { PageChromeProvider, usePageChrome } from '@/components/shell/page-chrome'

vi.mock('./uid-migration', () => ({ default: () => <div data-testid="uid-migration-body" /> }))
vi.mock('./use-uid-migration', () => ({
  useUidMigration: () => ({}),
  parseUidCsv: () => [],
  splitUidCsvLine: () => [],
}))

import AccountMigration from './migration'

afterEach(cleanup)

function ChromeProbe() {
  const { title, settingsNavInline } = usePageChrome()
  return <output data-testid="chrome-state">{`${title ?? ''}|${String(settingsNavInline)}`}</output>
}

it('旧UID移行入口では設定の副メニュー列を隠し、画面名に「UID移行」を設定する', () => {
  render(
    <PageChromeProvider>
      <ChromeProbe />
      <AccountMigration />
    </PageChromeProvider>,
  )
  expect(screen.getByTestId('chrome-state').textContent).toBe('UID移行|true')
  expect(screen.getByTestId('uid-migration-body')).toBeTruthy()
})
