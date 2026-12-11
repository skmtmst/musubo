import { Hono } from 'hono';
import { beforeEach, expect, it, vi } from 'vitest';
import type { Env } from '../worker-env.js';

const mocks = vi.hoisted(() => ({ scope: vi.fn(), access: vi.fn(), feature: vi.fn(), put: vi.fn() }));
vi.mock('../services/account-access.js', async original => ({
  ...await original<typeof import('../services/account-access.js')>(),
  getVisibleLineAccountScope: mocks.scope,
  canAccessAllLineAccounts: mocks.access,
}));
vi.mock('../services/feature-enforcement.js', async original => ({
  ...await original<typeof import('../services/feature-enforcement.js')>(),
  accountFeatureAvailability: mocks.feature,
}));
import { featureEnforcementMiddleware } from '../middleware/feature-enforcement.js';
import { images } from './images.js';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
beforeEach(() => {
  vi.clearAllMocks();
  mocks.scope.mockResolvedValue({ ids: ['a'], accounts: [], allowedAccountIds: ['a'] });
  mocks.access.mockImplementation(async (_db, _staff, ids) => ids.every((id: string) => ['a', 'b'].includes(id)));
  mocks.feature.mockImplementation(async (_db, id) => ({ effectiveEnabled: id === 'a', reason: 'company_disabled' }));
});
async function upload(options: { query?: string; header?: string; assigned?: string; data?: string; binary?: boolean } = {}) {
  const app = new Hono<Env>();
  app.use('*', async (c, next) => {
    c.set('staff', { id: 'actor', name: 'Owner', role: 'owner', readOnly: false, tenantId: 'tenant', assignedLineAccountId: options.assigned });
    await next();
  });
  app.use('/api/*', featureEnforcementMiddleware);
  app.route('/', images);
  return app.request('/api/images' + (options.query ?? ''), {
    method: 'POST', headers: { 'Content-Type': options.binary ? 'image/png' : 'application/json', ...(options.header ? { 'X-Line-Account-Id': options.header } : {}) },
    body: options.binary ? Uint8Array.from(atob(png), ch => ch.charCodeAt(0)) : JSON.stringify({ data: options.data ?? png, mimeType: 'image/png' }),
  }, { DB: {} as D1Database, IMAGES: { put: mocks.put } } as unknown as Env['Bindings']);
}
it('infers a single visible account for the existing binary client', async () => {
  const res = await upload({ binary: true });
  expect(res.status, await res.clone().text()).toBe(201);
  expect(mocks.put.mock.calls[0][2].customMetadata.lineAccountId).toBe('a');
});
it('checks the header-selected account instead of the staff default', async () => {
  mocks.scope.mockResolvedValue({ ids: ['a', 'b'], accounts: [], allowedAccountIds: ['a', 'b'] });
  expect((await upload({ header: 'b', assigned: 'a' })).status).toBe(403);
  expect(mocks.put).not.toHaveBeenCalled();
  expect(mocks.feature).toHaveBeenCalledWith(expect.anything(), 'b', 'media', expect.anything());
});
it('allows an enabled header selection', async () => {
  mocks.scope.mockResolvedValue({ ids: ['a', 'b'], accounts: [], allowedAccountIds: ['a', 'b'] });
  expect((await upload({ header: 'a' })).status).toBe(201);
  expect(mocks.put.mock.calls[0][2].customMetadata.lineAccountId).toBe('a');
});
it('keeps a valid explicit query working', async () => {
  expect((await upload({ query: '?account_id=a' })).status).toBe(201);
});
it('rejects conflicting query/header accounts without saving', async () => {
  expect((await upload({ query: '?account_id=a', header: 'b' })).status).toBe(403);
  expect(mocks.put).not.toHaveBeenCalled();
});
it('rejects foreign accounts but accepts the selected store for multi-store clients', async () => {
  expect((await upload({ header: 'foreign' })).status).toBe(403);
  mocks.scope.mockResolvedValue({ ids: ['a', 'b'], accounts: [], allowedAccountIds: ['a', 'b'] });
  expect((await upload({ header: 'a', binary: true })).status).toBe(201);
  expect(mocks.put).toHaveBeenCalledOnce();
});
it('returns 400 for invalid base64 instead of 500', async () => {
  const res = await upload({ query: '?account_id=a', data: '%%%invalid%%%' });
  expect(res.status, await res.clone().text()).toBe(400);
  expect(mocks.put).not.toHaveBeenCalled();
});
it('keeps the assigned account usable without an explicit selection', async () => {
  mocks.scope.mockResolvedValue({ ids: ['a', 'b'], accounts: [], allowedAccountIds: ['a', 'b'] });
  expect((await upload({ assigned: 'a' })).status).toBe(201);
  expect(mocks.put.mock.calls[0][2].customMetadata.lineAccountId).toBe('a');
});
it('does not infer an enabled account when the only visible account is disabled', async () => {
  mocks.scope.mockResolvedValue({ ids: ['b'], accounts: [], allowedAccountIds: ['b'] });
  expect((await upload({ binary: true })).status).toBe(403);
  expect(mocks.put).not.toHaveBeenCalled();
});
it('rejects an upload when there is no visible account', async () => {
  mocks.scope.mockResolvedValue({ ids: [], accounts: [], allowedAccountIds: [] });
  expect((await upload({ binary: true })).status).toBe(400);
  expect(mocks.put).not.toHaveBeenCalled();
});
