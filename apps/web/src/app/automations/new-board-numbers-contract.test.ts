// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const receivedProps = vi.hoisted(() => [] as Array<Record<string, unknown>>)

vi.mock('@/v8/automations/create/create', () => ({
  NewAutomationV8: (props: Record<string, unknown>) => {
    receivedProps.push(props)
    return React.createElement('div', { 'data-testid': 'v8-create-entry' }, 'ルールを作る')
  },
}))

import NewAutomationEntry from './new/page'

afterEach(() => {
  cleanup()
  receivedProps.length = 0
  delete document.documentElement.dataset.theme
})

describe('オートメーション作成の入口', () => {
  it('作成の入口はV8本体にchrome="create"で直結し、テーマ切替で別画面へ分岐しない', () => {
    document.documentElement.dataset.theme = 'v7'
    render(React.createElement(NewAutomationEntry))
    expect(screen.getByTestId('v8-create-entry')).toBeTruthy()
    expect(receivedProps).toEqual([expect.objectContaining({ chrome: 'create' })])
  })
})
