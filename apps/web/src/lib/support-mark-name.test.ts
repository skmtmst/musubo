import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from './api'
import { supportMarkNameToSave, withSupportMarkLabel } from './support-mark-name'

afterEach(() => vi.unstubAllGlobals())

describe('対応マークの「終わった」の言葉', () => {
  it('初めからのマークは受信箱と同じ「対応済み」で見せ、データの名前を一緒に持つ', () => {
    const mark = { id: 'mark_done', name: '解決済', color: '#123456' }
    expect(withSupportMarkLabel(mark)).toEqual({ ...mark, name: '対応済み', storedName: '解決済' })
    expect(mark.name).toBe('解決済')
    expect(withSupportMarkLabel({ id: 'mark_done_acc-1', name: '解決済', createdAt: '2026-10-01T09:00:00.000+09:00' }).name).toBe('対応済み')
  })
  it('色を変えても、初めからのマークの見え方は変わらない', () => {
    for (const color of ['#10B981', '#16A34A', '#2563D4', undefined]) expect(withSupportMarkLabel({ id: 'mark_done', name: '解決済', color }).name).toBe('対応済み')
  })
  it('お店のマークの名は、初めからのマークと同じ色・同じ言葉でもそのまま出す', () => {
    for (const color of ['#10B981', '#16A34A', '#2563D4']) expect(withSupportMarkLabel({ id: '5f0c1f0e-0000-4000-8000-000000000001', name: '解決済', color, createdAt: '2026-10-01T09:00:00.000+09:00' }).name).toBe('解決済')
    expect(withSupportMarkLabel({ id: 'mark_done', name: '完了した' }).name).toBe('完了した')
  })
  it('「対応済み」で始まった店が「解決済」に変えた名は、そのまま出す。作られた日が分からない時もそのまま出す', () => {
    expect(withSupportMarkLabel({ id: 'mark_done_acc-2', name: '解決済', createdAt: '2026-12-20T09:00:00.000+09:00' }).name).toBe('解決済')
    expect(withSupportMarkLabel({ id: 'mark_done_acc-2', name: '解決済' }).name).toBe('解決済')
  })
  it('名前を変えていなければデータの名前を、変えていれば入れた名前を保存する', () => {
    const shown = withSupportMarkLabel({ id: 'mark_done', name: '解決済' })
    expect(supportMarkNameToSave(shown, '対応済み')).toBe('解決済')
    expect(supportMarkNameToSave(shown, ' 完了 ')).toBe('完了')
    expect(supportMarkNameToSave({ id: 'mine', name: '至急' }, '至急')).toBe('至急')
    expect(supportMarkNameToSave(undefined, '新しい名')).toBe('新しい名')
  })
  it('一覧と保存の返事は、同じ見え方になる', async () => {
    const mark = { id: 'mark_done', name: '解決済', color: '#2563D4', createdAt: '2026-08-01T00:00:00.000' }
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => new Response(JSON.stringify({ success: true, data: init?.method && init.method !== 'GET' ? mark : [mark] }), { status: 200, headers: { 'content-type': 'application/json' } })))
    const list = await api.supportMarks.list('acc')
    const saved = await api.supportMarks.update('mark_done', 'acc', { color: '#2563D4' })
    expect(list.success && list.data[0]).toMatchObject({ name: '対応済み', storedName: '解決済' })
    expect(saved.success && saved.data).toMatchObject({ name: '対応済み', storedName: '解決済' })
  })
})
