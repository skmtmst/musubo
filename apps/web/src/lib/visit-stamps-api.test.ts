import { beforeEach, expect, test, vi } from 'vitest';
const transport = vi.hoisted(() => ({ request: vi.fn(), blob: vi.fn() }));
vi.mock('./api', () => ({ fetchApi: transport.request, fetchApiBlob: transport.blob }));
import { visitStampsApi } from './visit-stamps-api';

beforeEach(() => { transport.request.mockReset(); transport.request.mockResolvedValue({ success: true, data: {} }); });
test('店の記録一覧は案Aの契約の印を付けて読む（旧特典の返却分の印を受け取るため）', async () => {
  await visitStampsApi.entries({ accountId: 'shop', page: 2, pageSize: 20 });
  expect(transport.request).toHaveBeenLastCalledWith('/api/visit-stamps/entries?accountId=shop&page=2&pageSize=20', { headers: { 'X-Visit-Stamp-Contract': 'milestone-v1' } });
});
