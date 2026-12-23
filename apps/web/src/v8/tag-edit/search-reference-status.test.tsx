// @vitest-environment happy-dom
import React from 'react'
import { afterEach, describe, it, expect, vi } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
const f = vi.hoisted(() => ({ fields: vi.fn(), marks: vi.fn(), forms: vi.fn(), scenarios: vi.fn(), conditions: { all: [] as Array<Record<string, string>>, any: [] } }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }), useSearchParams: () => new URLSearchParams('id=s') }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'a', selectedAccount: { name: '人工店' } }) }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/staff-role', () => ({ useStaffRole: () => 'owner', canManageRole: () => true }))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  const list = async () => ({ success: true, data: [] })
  return { ...actual, api: { ...actual.api,
    savedSearches: { ...actual.api.savedSearches, list: async () => ({ success: true, items: [], summary: { total: 0 } }), detail: async () => ({ success: true, data: { id: 's', name: '人工検索', conditions: f.conditions, revision: 1, isShared: false, match: { total: 0, byChannel: { line: 0, mail: 0 }, calculatedAt: '', error: null } } }) },
    tags: { list }, scenarios: { list: (...args: unknown[]) => f.scenarios(...args) }, operators: { list },
    friendFields: { list: (...args: unknown[]) => f.fields(...args) }, supportMarks: { list: (...args: unknown[]) => f.marks(...args) }, forms: { list: (...args: unknown[]) => f.forms(...args) } } }
})
import SearchEdit from './search-edit'
afterEach(() => { cleanup(); f.conditions.all = []; vi.resetAllMocks() })

const ok = (data: unknown[]) => async () => ({ success: true, data })
const fail = async () => { throw new Error('fixture failure') }
const cases = [
  { name: '友だち情報の項目', condition: { kind: 'field', key: 'blood', op: 'eq', value: 'A' }, noun: '友だち情報欄', api: 'fields' as const, other: [{ id: 'ff-9', fieldKey: 'birthday', name: '誕生日' }] },
  { name: '対応マーク', condition: { kind: 'mark', op: 'eq', value: 'mk-1' }, noun: '対応マーク', api: 'marks' as const, other: [{ id: 'mk-9', name: '要折り返し' }] },
  { name: 'シナリオ', condition: { kind: 'scenario', op: 'eq', value: 'sc-1' }, noun: 'シナリオ', api: 'scenarios' as const, other: [{ id: 'sc-9', name: '冬のフォロー' }] },
  { name: '回答フォーム', condition: { kind: 'form', op: 'exists', value: 'fm-1' }, noun: '回答フォーム', api: 'forms' as const, other: [{ id: 'fm-9', name: 'アンケート' }] },
]

describe('保存した検索の条件の選ぶ欄は、読み込めなかった時と選べなくなった時を分けて出す', () => {
  for (const c of cases) {
    const setup = (state: 'ready' | 'error') => {
      f.conditions.all = [c.condition]
      for (const key of ['fields', 'marks', 'forms', 'scenarios'] as const) f[key].mockImplementation(ok([]))
      f[c.api].mockImplementation(state === 'error' ? fail : ok(c.other))
    }
    it(`${c.name}：読み込めなかった時は、読み込めなかったと出す`, async () => {
      setup('error')
      render(<SearchEdit />)
      expect(await screen.findByText(`${c.noun}を読み込めませんでした`)).toBeTruthy()
      expect(screen.queryByText(`${c.noun}は今は選べません`)).toBeNull()
    })
    it(`${c.name}：読み込んだ候補に無い時は、選び直しを求める`, async () => {
      setup('ready')
      render(<SearchEdit />)
      expect(await screen.findByText(`${c.noun}は今は選べません`)).toBeTruthy()
      expect(screen.queryByText(/選択済みの/)).toBeNull()
    })
  }
})
