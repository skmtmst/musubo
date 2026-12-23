// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

const pending = vi.hoisted(() => () => new Promise(() => {}))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'acc-1' }) }))
vi.mock('@/components/scenarios/scenario-reference-data', () => ({ scenarioReferenceData: { templates: pending, reminders: pending, events: pending } }))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    eventsApi: { ...actual.eventsApi, listEvents: pending },
    api: { ...actual.api, tags: { list: pending }, friendFields: { list: pending }, supportMarks: { list: pending }, scenarios: { list: pending }, commonVars: { list: pending }, notifications: { operatorRules: { list: pending } }, templates: { list: pending }, reminders: { list: pending } },
  }
})

import { useActionOptions } from './inline-action-list'

afterEach(cleanup)

it('候補が届くまでは、最初の描画から読み込み中として扱う', () => {
  const seen: Array<boolean | undefined> = []
  function Probe() {
    seen.push(useActionOptions().targetsLoading)
    return null
  }
  render(<Probe />)
  expect(seen.length).toBeGreaterThan(0)
  expect(seen.every((value) => value === true)).toBe(true)
})
