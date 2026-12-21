import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, expect, it, vi } from 'vitest';
import { registerManageTrafficPools } from '../src/tools/manage-traffic-pools.js';
import { registerManageMessageTemplates } from '../src/tools/manage-message-templates.js';
import { registerGetFriendDetail } from '../src/tools/get-friend-detail.js';

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
const cases: Array<[(server: McpServer) => void, Record<string, unknown>]> = [
  [registerManageTrafficPools, { action: 'delete', poolId: '../staff' }],
  [registerManageTrafficPools, { action: 'remove_account', poolId: 'pool', poolAccountId: '../../staff' }],
  [registerManageMessageTemplates, { action: 'get', templateId: '../staff' }],
  [registerGetFriendDetail, { friendId: '../staff', includeMessages: true }],
];

it.each(cases)('MCPでIDから別のAPIへ移動する要求は送らない：%j', async (register, args) => {
  vi.stubEnv('LINE_HARNESS_API_URL', 'https://api.example.test');
  vi.stubEnv('LINE_HARNESS_API_KEY', 'test-key');
  const fetchMock = vi.fn().mockResolvedValue(Response.json({ success: true, data: {} }));
  vi.stubGlobal('fetch', fetchMock);
  const tool = vi.fn();
  register({ tool } as unknown as McpServer);
  const run = tool.mock.calls[0][3] as (args: Record<string, unknown>) => Promise<{ isError?: boolean }>;
  expect((await run(args)).isError).toBe(true);
  expect(fetchMock).not.toHaveBeenCalled();
});
