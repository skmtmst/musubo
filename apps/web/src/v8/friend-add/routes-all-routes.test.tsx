// @vitest-environment happy-dom
import React, { useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { FriendAddRuleDefinition } from '@/lib/api'
import { EMPTY_DEFINITION, EMPTY_RULE } from './editor-model'
vi.mock('@/lib/use-narrow-viewport', () => ({ useNarrowViewport: () => false }))
vi.mock('@/components/shared/condition-builder', () => ({ default: () => null }))
import { RoutesStep } from './editor-basic-routes'
import { friendAddFlowSteps } from './flow'
import { ALL_ROUTES_LABEL, routeTargetText } from './text'
afterEach(cleanup)

const options = { routes: [{ id: 'route-1', name: '店頭QR', kind: 'QR' }, { id: 'route-2', name: 'チラシ', kind: 'URL' }], tags: [], scenarios: [], folders: [] }
let latest: FriendAddRuleDefinition = EMPTY_DEFINITION
function Host({ initial, canEdit = true }: { initial: FriendAddRuleDefinition; canEdit?: boolean }) {
  const [definition, setDefinition] = useState(initial)
  latest = definition
  return <RoutesStep rule={EMPTY_RULE} definition={definition} setDefinition={setDefinition} options={options} routeUses={new Map()} toggleRoute={(id) => setDefinition((current) => ({ ...current, routeIds: [...current.routeIds, id] }))} canEdit={canEdit} />
}

it('すべての友だち追加を選ぶと、リンクの一覧を畳み、選んでいたリンクを外して重なりの決まりを出す', () => {
  render(<Host initial={{ ...EMPTY_DEFINITION, routeIds: ['route-1'] }} />)
  expect(screen.getAllByRole('checkbox')).toHaveLength(2)
  fireEvent.click(screen.getByRole('radio', { name: /すべての友だち追加/ }))
  expect(latest.allRoutes).toBe(true)
  expect(latest.routeIds).toEqual([])
  expect(screen.queryAllByRole('checkbox')).toHaveLength(0)
  expect(screen.queryByRole('searchbox')).toBeNull()
  expect(screen.getByText('ほかの設定と重なったら、順番が小さい方の1つだけが送られます（二重には送りません）。')).toBeTruthy()
  fireEvent.click(screen.getByRole('radio', { name: /選んだ友だち追加URLから来た人/ }))
  expect(latest.allRoutes).toBe(false)
  expect(screen.getAllByRole('checkbox')).toHaveLength(2)
})

it('すべての友だち追加を選んだ時は、選んだ数の欄に呼び名を重ねて出さず、リンクを選ぶ時は数を出す', () => {
  const { container } = render(<Host initial={{ ...EMPTY_DEFINITION, routeIds: ['route-1'] }} />)
  expect(screen.getByText('1つ選んでいます')).toBeTruthy()
  fireEvent.click(screen.getByRole('radio', { name: /すべての友だち追加/ }))
  const named = Array.from(container.querySelectorAll('span,p')).filter((node) => node.textContent?.trim() === 'すべての友だち追加' && !node.closest('label'))
  expect(named).toHaveLength(0)
  fireEvent.click(screen.getByRole('radio', { name: /選んだ友だち追加URLから来た人/ }))
  expect(screen.getByText('選んでいません')).toBeTruthy()
})

it('閲覧のみでは選ぶ形を置かず、すべての友だち追加であることを文字で見せる', () => {
  render(<Host initial={{ ...EMPTY_DEFINITION, allRoutes: true }} canEdit={false} />)
  expect(screen.queryAllByRole('radio')).toHaveLength(0)
  expect((screen.getByRole('textbox', { name: '送る相手の入口' }) as HTMLInputElement).value).toBe(ALL_ROUTES_LABEL)
})

it('確認・公開の行と流れの説明は、すべての友だち追加をその呼び名で出す', () => {
  expect(routeTargetText({ allRoutes: true }, [])).toBe(ALL_ROUTES_LABEL)
  expect(routeTargetText({}, [])).toBe('未選択')
  expect(routeTargetText({ allRoutes: false }, ['店頭QR', 'チラシ'])).toBe('店頭QR・チラシ')
  const [route] = friendAddFlowSteps({ isFallback: false, routeNames: [], missingRouteCount: 0, friendKind: 'first_time', definition: { ...EMPTY_DEFINITION, allRoutes: true }, scenarioName: null })
  expect(route.title).toBe(ALL_ROUTES_LABEL)
  expect(route.detail).toContain('順番が小さい方の1つだけ')
})

it('使えなくなった友だち追加URLが残っている時は知らせ、「外す」でそれだけを外せる', () => {
  render(<Host initial={{ ...EMPTY_DEFINITION, routeIds: ['route-1', 'gone'] }} />)
  expect(screen.getByText('使えなくなった友だち追加URLが1つ入っています。')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '外す' }))
  expect(latest.routeIds).toEqual(['route-1'])
  expect(screen.queryByText(/使えなくなった友だち追加URL/)).toBeNull()
})
