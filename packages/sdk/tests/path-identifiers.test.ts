import { afterEach, describe, expect, it, vi } from 'vitest';
import { LineHarness } from '../src/client.js';

afterEach(() => vi.unstubAllGlobals());
const client = new LineHarness({ apiUrl: 'https://api.example.test', apiKey: 'test-key' });
const operations: Array<[string, (id: string) => Promise<unknown>]> = [
  ['friends', (id) => client.friends.get(id)],
  ['tags', (id) => client.tags.delete(id)],
  ['staff', (id) => client.staff.get(id)],
  ['scenarios', (id) => client.scenarios.get(id)],
  ['broadcasts', (id) => client.broadcasts.get(id)],
  ['auto-replies', (id) => client.autoReplies.get(id)],
  ['forms', (id) => client.forms.get(id)],
  ['tracked-links', (id) => client.trackedLinks.get(id)],
  ['rich-menus', (id) => client.richMenus.delete(id)],
  ['conversations', (id) => client.conversations.get({ friendId: id })],
  ['ad-platforms', (id) => client.adPlatforms.delete(id)],
  ['images', (id) => client.images.delete(id)],
];

describe('IDから別のAPIへ移動できない', () => {
  it.each(operations)('%sはパスを変えるIDを送る前に拒否する', async (_name, run) => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ success: true, data: {} }));
    vi.stubGlobal('fetch', fetchMock);
    for (const id of ['.', '..', '../staff', 'bad\\name']) await expect(run(id)).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('文字としてのクエリ記号や日本語はIDの1区画へ符号化する', async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ success: true, data: {} }));
    vi.stubGlobal('fetch', fetchMock);
    await client.friends.get('友だち?x=1#part');
    expect(fetchMock).toHaveBeenCalledWith('https://api.example.test/api/friends/%E5%8F%8B%E3%81%A0%E3%81%A1%3Fx%3D1%23part', expect.anything());
  });
  it.each(['broadcasts', 'scenarios'] as const)('%sの店舗IDを別の検索条件として解釈させない', async (resource) => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ success: true, data: [] }));
    vi.stubGlobal('fetch', fetchMock);
    await client[resource].list({ accountId: 'account&limit=999#part' });
    const url = new URL(fetchMock.mock.calls[0][0] as string);
    expect(url.searchParams.get('lineAccountId')).toBe('account&limit=999#part');
    expect(url.searchParams.get('limit')).toBeNull();
    expect(url.hash).toBe('');
  });

  it('画像のフォルダ付きキーを保ち、各区画の記号だけを符号化する', async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ success: true, data: {} }));
    vi.stubGlobal('fetch', fetchMock);
    await client.images.delete('uploads/image?name.png');
    expect(fetchMock).toHaveBeenCalledWith('https://api.example.test/api/images/uploads/image%3Fname.png', expect.anything());
  });
});
