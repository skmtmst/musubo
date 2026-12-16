import { expect, it, vi } from 'vitest'
const request = vi.hoisted(() => vi.fn().mockResolvedValue({ success: true }))
vi.mock('../transport/request', () => ({ fetchApi: request }))
import { broadcastsMethods } from './broadcasts'
import { chatSafetyApi } from '../helpers/gap1'

it('作成の重複よけと本人確認のgrantを同時に送り、予約更新・送信・承認依頼でもgrantを送る', async () => {
  const api = broadcastsMethods.broadcasts
  await api.create({ title: '案内' } as never, { idempotencyKey: 'stable-key', stepUpToken: 'grant' })
  await api.update('b', { expectedVersion: 2, scheduledAt: '2099-01-01T00:00:00Z' }, 'grant')
  await api.send('b', { expectedVersion: 2, confirmedRecipientCount: 10 }, 'grant')
  await api.approval.request('b', { approverStaffId: 'staff' }, 'grant')
  await chatSafetyApi.confirmBroadcast('b', { expectedVersion: 2, confirmedRecipientCount: 10 }, 'grant')
  expect(request).toHaveBeenCalledTimes(5)
  for (const [, options] of request.mock.calls) expect(options.headers['X-Step-Up-Token']).toBe('grant')
  expect(request.mock.calls[0][1].headers['Idempotency-Key']).toBe('stable-key')
  for (const index of [2, 4]) {
    expect(request.mock.calls[index][1].headers['X-Confirm-Irreversible']).toBe('broadcast-send')
    expect(JSON.parse(request.mock.calls[index][1].body)).toEqual({ expectedVersion: 2, confirmedRecipientCount: 10 })
  }
})
