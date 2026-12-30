// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
const api = vi.hoisted(() => ({ list: vi.fn() }))
vi.mock('@/lib/api/helpers/gap3', () => ({ bookingPassPlansApi: api }))
import { usePassGrant } from './use-pass-grant'
afterEach(() => { cleanup(); vi.resetAllMocks() })
it('全ページから販売中だけを選び、先頭を既定にする', async () => {
 api.list.mockResolvedValueOnce({ data: { items: Array.from({ length: 50 }, (_, i) => ({ id: `draft-${i}`, status: 'draft' })), total: 52 } }).mockResolvedValueOnce({ data: { items: [{ id: 'sale', status: 'on_sale' }, { id: 'stop', status: 'stopped' }], total: 52 } })
 const { result } = renderHook(() => usePassGrant(true, 'a', 'f'))
 await waitFor(() => expect(result.current.status).toBe('ready'))
 expect(result.current.items.map(item => item.id)).toEqual(['sale'])
 expect(result.current.mode).toBe('sale')
 expect(api.list.mock.calls[1]).toEqual(['a', '', 50, 50])
})
it('店と友だちの切り替え後に古い応答を表示しない', async () => {
 let resolve!: (value: unknown) => void
 api.list.mockReturnValueOnce(new Promise(r => { resolve = r })).mockResolvedValue({ data: { items: [], total: 0 } })
 const { result, rerender } = renderHook(({ a, f }) => usePassGrant(true, a, f), { initialProps: { a: 'a', f: 'f' } })
 rerender({ a: 'b', f: 'g' })
 await waitFor(() => expect(result.current.status).toBe('ready'))
 await act(async () => resolve({ data: { items: [{ id: 'old', status: 'on_sale' }], total: 1 } }))
 expect(result.current.items).toEqual([])
 expect(result.current.mode).toBe('manual')
})
it('失敗を示し、再取得で空の一覧へ復旧する', async () => {
 api.list.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ data: { items: [], total: 0 } })
 const { result } = renderHook(() => usePassGrant(true, 'a', 'f'))
 await waitFor(() => expect(result.current.status).toBe('error'))
 act(() => result.current.retry())
 await waitFor(() => expect(result.current.status).toBe('ready'))
 expect(result.current.mode).toBe('manual')
})
