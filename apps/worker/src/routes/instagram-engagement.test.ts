import {createHmac} from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';

const dbMocks = {
  getPlatformSetting: async () => 'false', // Explicit Off fixture for route authorization.
  getStaffByApiKey: vi.fn().mockResolvedValue(null),
  applyMileageRulesForEvent: vi.fn(),
  getFriendById: async()=>({id:'friend-1',line_account_id:'a'}),
};
vi.mock('@line-crm/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@line-crm/db')>();
  return {...dbMocks,isDeletedCustomerId:actual.isDeletedCustomerId};
});
vi.mock('../services/mileage-write-guard.js',()=>({blockEcMileageWrite:async()=>null}));
vi.mock('../services/account-access.js',()=>({canAccessAllLineAccounts:async()=>true}));

const { authMiddleware } = await import('../middleware/auth.js');
const { instagramEngagement } = await import('./instagram-engagement.js');
type Env = import('../index.js').Env;
const env = { DB: {} as D1Database, API_KEY: 'owner-key',IG_HARNESS_LINK_SECRET:'fixture' } as unknown as Env['Bindings'];

function call(body: Record<string, unknown>, authorization = 'Bearer owner-key') {
  const app = new Hono<Env>();
  app.use('*', authMiddleware);
  app.route('/', instagramEngagement);
  const raw=JSON.stringify(body),timestamp=String(Math.floor(Date.now()/1000));
  return app.request('/api/integrations/ig-harness/engagement', {
    method: 'POST',
    headers: { Authorization: authorization, 'Content-Type': 'application/json', 'X-IG-Harness-Timestamp':timestamp,'X-IG-Harness-Signature':'sha256='+createHmac('sha256','fixture').update(timestamp+'.'+raw).digest('hex') },
    body: JSON.stringify(body),
  }, env);
}

beforeEach(() => {
  vi.clearAllMocks();
  dbMocks.getStaffByApiKey.mockResolvedValue(null);
  dbMocks.applyMileageRulesForEvent.mockResolvedValue({
    event: { id: 'event-1' }, granted: [], queued: true,
  });
});

describe('IG Harness engagement receiver', () => {
  it('requires the LINE Harness connection API key', async () => {
    expect((await call({}, '')).status).toBe(401);
  });

  it('applies configured rules to a linked Instagram action', async () => {
    const response = await call({
      friendId: 'friend-1',
      eventType: 'instagram_comment_created',
      sourceEventId: 'comment-1',
      subjectKey: 'post-1',
      metadata: { mediaId: 'post-1' },
    });
    expect(response.status).toBe(202);
    expect(dbMocks.applyMileageRulesForEvent).toHaveBeenCalledWith(env.DB, {
      friendId: 'friend-1', eventType: 'instagram_comment_created', source: 'instagram',
      sourceEventId: 'comment-1', subjectKey: 'post-1', metadata: { mediaId: 'post-1' },
    });
  });

  it('excludes erased customers before applying any rules', async () => {
    const response = await call({friendId:'deleted-customer:erased',eventType:'instagram_comment_created',sourceEventId:'erased-comment'});
    expect(response.status).toBe(404);
    expect(dbMocks.applyMileageRulesForEvent).not.toHaveBeenCalled();
  });

  it('rejects event names outside the fixed Instagram allowlist', async () => {
    const response = await call({
      friendId: 'friend-1', eventType: 'adjust_balance', sourceEventId: 'x',
    });
    expect(response.status).toBe(422);
    expect(dbMocks.applyMileageRulesForEvent).not.toHaveBeenCalled();
  });
});
