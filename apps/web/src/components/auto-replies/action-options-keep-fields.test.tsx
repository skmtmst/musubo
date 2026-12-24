// @vitest-environment happy-dom
import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'

/* 取得した候補の形（フォルダ・タググループ・本文の見本など）を、選ぶ窓が読めるようにそのまま残す。 */
const rows = vi.hoisted(() => ({
  tags: [{ id: 'tag-1', name: 'VIP顧客', groupId: 'tag-group-1', color: '#16a34a', status: 'active' }],
  fields: [{ id: 'field-1', name: '誕生日', folderId: 'field-folder-1', fieldKey: 'birthday', type: 'date', status: 'read_only' }],
  scenarios: [{ id: 'scenario-1', name: '初回のご案内', folderId: 'scenario-folder-1', status: 'active' }],
  templates: [{ id: 'template-1', name: '案内', folderId: 'template-folder-1', messageType: 'text', messageContent: '本文の見本' }],
  reminders: [{ id: 'reminder-1', name: '翌日', folderId: 'reminder-folder-1' }],
  events: [{ id: 'event-1', name: '相談会', folderId: 'event-folder-1' }],
}))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'keep-fields-account' }) }))
vi.mock('@/lib/api', () => ({
  api: {
    tags: { list: async () => ({ success: true, data: rows.tags }) },
    friendFields: { list: async () => ({ success: true, data: rows.fields }) },
    supportMarks: { list: async () => ({ success: true, data: [] }) },
    scenarios: { list: async () => ({ success: true, data: rows.scenarios }) },
    commonVars: { list: async () => ({ success: true, data: [] }) },
    notifications: { operatorRules: { list: async () => ({ success: true, data: { items: [] } }) } },
    templates: { list: async () => ({ success: true, data: rows.templates }) },
    reminders: { list: async () => ({ success: true, data: rows.reminders }) },
  },
  eventsApi: { listEvents: async () => ({ items: rows.events }) },
  ApiError: class ApiError extends Error { code = '' },
}))
import { useActionOptions } from './inline-action-list'

afterEach(cleanup)

test('タグ・友だち情報欄・シナリオ・テンプレート・リマインダ・イベントの候補は、取得した項目を残したまま状態だけそろえる', async () => {
  const { result } = renderHook(useActionOptions)
  await waitFor(() => expect(result.current.targetsLoading).toBe(false))
  expect(result.current.tags).toEqual([{ ...rows.tags[0], status: 'active' }])
  expect(result.current.fields).toEqual([{ ...rows.fields[0], status: 'active' }])
  expect(result.current.scenarios).toEqual(rows.scenarios)
  expect(result.current.templates).toEqual(rows.templates)
  expect(result.current.reminders).toEqual(rows.reminders)
  expect(result.current.events?.[0]).toMatchObject(rows.events[0])
})
