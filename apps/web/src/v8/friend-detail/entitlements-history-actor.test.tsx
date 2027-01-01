// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ history: vi.fn() }))
vi.mock('@/lib/api/helpers/booking-entitlements', () => ({ bookingEntitlementsApi: api }))
import { EntitlementDrawer } from './entitlements'

afterEach(cleanup)
const item = { id: 'ticket-1', name: 'カット券', kind: 'ticket', remaining: 5, expires_at: '2027-01-01T00:00:00.000Z', version: 3, status: 'active' }
const event = (id: string, over: Record<string, unknown>) => ({
  id, entitlement_id: 'ticket-1', action: 'adjust', reason: '店で直した', actor_type: 'staff', actor_id: '9f0c2b7e-1111-4222-8333-444455556666',
  before_json: '{"remaining":4}', after_json: '{"remaining":5}', request_json: '{}', created_at: '2026-12-01T00:00:00.000Z', ...over,
})

it('履歴の「だれ」は名前・お客さま・自動・不明で出し、内部の番号を出さない', async () => {
  api.history.mockResolvedValue({ data: [
    event('named', { actor_name: '山田 花子' }), event('left', { actor_name: null }), event('older-server', {}),
    event('used', { action: 'consume', actor_type: 'system', actor_id: '77aa-booking', actor_name: null }),
    event('bought', { action: 'grant', actor_type: 'system', actor_id: 'stripe-test', actor_name: null }),
  ] })
  render(<EntitlementDrawer item={item as never} accountId="account-a" friendName="確認用の友だち" canEdit={false} onClose={() => {}} onAdd={() => {}} />)
  const table = await screen.findByRole('table', { name: 'カット券の履歴' })
  const who = within(table).getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('cell').at(-1)?.textContent)
  expect(who).toEqual(['山田 花子', '不明', '不明', '自動', 'お客さま'])
  expect(document.body.innerHTML).not.toMatch(/9f0c2b7e|77aa-booking|stripe-test/)
})
