import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { Env } from '../worker-env.js';

const mocks = {
  getTemplatesWithUsageCount: vi.fn(),
  getTemplateSendCounts: vi.fn(),
  getTemplateById: vi.fn(),
  getTemplateUsage: vi.fn(),
  createTemplate: vi.fn(),
  updateTemplate: vi.fn(),
  saveTemplateDraft: vi.fn(),
  publishTemplate: vi.fn(),
  hasTemplateDraft: vi.fn().mockReturnValue(false),
  deleteTemplate: vi.fn(),
  deleteCreatedTemplateDraft: vi.fn(),
  getCarouselTapTotals: vi.fn(),
  getFolderById: vi.fn(),
  listTemplateVersions: vi.fn().mockResolvedValue([]),
  revertTemplateToVersion: vi.fn(),
  listTemplateReferences: vi.fn().mockResolvedValue([]),
  listBroadcastReferences: vi.fn().mockResolvedValue([]),
  getBroadcastDeleteBlockers: vi.fn().mockResolvedValue([]),
  getPinnedReminderDeleteBlockers: vi.fn().mockResolvedValue([]),
};
vi.mock('@line-crm/db', () => mocks);

const accountAccess = {
  canAccessAllLineAccounts: vi.fn(),
  getVisibleLineAccountScope: vi.fn(),
};
vi.mock('../services/account-access.js', () => accountAccess);

const { templates } = await import('./templates.js');

function makeApp() {
  const app = new Hono<Env>();
  app.use('*', async (c, next) => {
    c.set('staff', { id: 'u-1', name: 'テスト', role: 'owner', readOnly: false });
    return next();
  });
  app.route('/', templates);
  return app;
}

const env = { DB: {prepare:(query:string)=>{
  if(!query.includes('FROM style_starter_items'))throw new Error('Unexpected direct query');
  return {bind:()=>({all:async()=>({results:[]})})};
}} as unknown as D1Database };

const EMPTY_USAGE = {
  autoReplies: [],
  automations: [],
  scenarioSteps: [],
  reminderSteps: [],
  richMenuAreas: [],
  trackedLinks: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getTemplateUsage.mockResolvedValue(EMPTY_USAGE);
  mocks.getTemplateSendCounts.mockResolvedValue(new Map());
  mocks.getTemplateById.mockResolvedValue({ id: 'tpl-1', line_account_id: 'account-1' });
  accountAccess.canAccessAllLineAccounts.mockResolvedValue(true);
  accountAccess.getVisibleLineAccountScope.mockResolvedValue({
    allowedAccountIds: ['account-1'],
    canSeeUnassigned: false,
  });
});

describe('テンプレートの削除', () => {
  it.each([
    ['自動応答', { autoReplies: [{ id: 'ar-1' }] }],
    ['オートメーション', { automations: [{ id: 'au-1' }] }],
    ['シナリオ', { scenarioSteps: [{ stepId: 'ss-1' }] }],
    ['リマインダ', { reminderSteps: [{ stepId: 'rs-1' }] }],
    ['リッチメニュー', { richMenuAreas: [{ areaId: 'rm-1' }] }],
    ['友だち追加URL', { trackedLinks: [{ id: 'tl-1' }] }],
  ])('%sで使用中なら409で止める', async (_label, partial) => {
    mocks.getTemplateUsage.mockResolvedValue({ ...EMPTY_USAGE, ...partial });

    const response = await makeApp().fetch(
      new Request('https://example.com/api/templates/tpl-1', { method: 'DELETE' }),
      env,
    );
    const body = await response.json() as { code: string; usageCount: number };

    expect(response.status).toBe(409);
    expect(body).toMatchObject({ code: 'IN_USE', usageCount: 1 });
    expect(mocks.deleteTemplate).not.toHaveBeenCalled();
  });

  it('R347: 旧版に固定された送信待ちの登録があれば409で止める', async () => {
    mocks.getPinnedReminderDeleteBlockers.mockResolvedValueOnce([
      { enrollmentId: 'fr-1', reminderId: 're-1', reminderName: '前日案内', versionNumber: 1, enrollmentStatus: 'active', targetDate: '2026-10-05' },
    ]);

    const response = await makeApp().fetch(
      new Request('https://example.com/api/templates/tpl-1', { method: 'DELETE' }),
      env,
    );
    const body = await response.json() as { code: string; usageCount: number; error: string };

    expect(response.status).toBe(409);
    expect(body).toMatchObject({ code: 'IN_USE', usageCount: 1 });
    expect(body.error).toContain('送信待ちの通知1件');
    expect(mocks.deleteTemplate).not.toHaveBeenCalled();
  });

  it('自動保存した下書きの削除では版が進んだら消さない', async () => {
    mocks.getTemplateById.mockResolvedValue({ id: 'tpl-1', line_account_id: 'account-1', published_version: 0, draft_revision: 3 });
    const response = await makeApp().fetch(new Request('https://example.com/api/templates/tpl-1?expectedDraftRevision=2', { method: 'DELETE' }), env);
    expect(response.status).toBe(409);
    expect(mocks.deleteTemplate).not.toHaveBeenCalled();
  });

  it('削除直前に版が変わったら409で止める', async () => {
    mocks.getTemplateById.mockResolvedValue({ id: 'tpl-1', line_account_id: 'account-1', published_version: 0, draft_revision: 2 });
    mocks.deleteCreatedTemplateDraft.mockResolvedValue(false);
    const response = await makeApp().fetch(new Request('https://example.com/api/templates/tpl-1?expectedDraftRevision=2', { method: 'DELETE' }), env);
    expect(response.status).toBe(409);
    expect(mocks.deleteCreatedTemplateDraft).toHaveBeenCalledWith(env.DB, 'tpl-1', 2);
    expect(mocks.deleteTemplate).not.toHaveBeenCalled();
  });

  it('どこからも使われていなければ削除できる', async () => {
    const response = await makeApp().fetch(
      new Request('https://example.com/api/templates/tpl-1', { method: 'DELETE' }),
      env,
    );

    expect(response.status).toBe(200);
    expect(mocks.deleteTemplate).toHaveBeenCalledWith(env.DB, 'tpl-1');
  });
});

describe('テンプレートのLINEアカウント境界', () => {
  it('別統括のテンプレート詳細は存在しないものとして返す', async () => {
    accountAccess.canAccessAllLineAccounts.mockResolvedValue(false);
    const response = await makeApp().fetch(
      new Request('https://example.com/api/templates/tpl-1'),
      env,
    );

    expect(response.status).toBe(404);
    expect(mocks.getTemplateUsage).not.toHaveBeenCalled();
  });

  // 使用先の集計・詳細はテンプレートと同じアカウントの設定だけを
  // 対象にする。別アカウントの設定は名前も遷移先も見せられないので、
  // 数だけ数えると削除が永久に止まる。
  it('詳細の使用先はテンプレートのアカウントで絞ってDB層へ渡す', async () => {
    const response = await makeApp().fetch(
      new Request('https://example.com/api/templates/tpl-1'),
      env,
    );

    expect(response.status).toBe(200);
    expect(mocks.getTemplateUsage).toHaveBeenCalledWith(env.DB, 'tpl-1', 'account-1');
  });

  it('使用先一覧APIもテンプレートのアカウントで絞ってDB層へ渡す', async () => {
    const response = await makeApp().fetch(
      new Request('https://example.com/api/templates/tpl-1/usages'),
      env,
    );

    expect(response.status).toBe(200);
    expect(mocks.getTemplateUsage).toHaveBeenCalledWith(env.DB, 'tpl-1', 'account-1');
  });

  it('削除の使用中断定もテンプレートのアカウントで絞る', async () => {
    mocks.getTemplateUsage.mockResolvedValue({ ...EMPTY_USAGE, autoReplies: [{ id: 'ar-1' }] });
    const response = await makeApp().fetch(
      new Request('https://example.com/api/templates/tpl-1', { method: 'DELETE' }),
      env,
    );

    expect(response.status).toBe(409);
    expect(mocks.getTemplateUsage).toHaveBeenCalledWith(env.DB, 'tpl-1', 'account-1');
  });

  it('新規作成はLINEアカウント所属を必須にする', async () => {
    const response = await makeApp().fetch(
      new Request('https://example.com/api/templates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: '挨拶', messageType: 'text', messageContent: 'こんにちは' }),
      }),
      env,
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: 'account_id_required' , fields: expect.any(Object), error: expect.any(String) });
    expect(mocks.createTemplate).not.toHaveBeenCalled();
  });

  it('一覧は選択中LINEアカウントだけをDB層へ渡す', async () => {
    mocks.getTemplatesWithUsageCount.mockResolvedValue({ items: [], total: 0 });
    mocks.getCarouselTapTotals.mockResolvedValue(new Map());
    const response = await makeApp().fetch(
      new Request('https://example.com/api/templates?account_id=account-1'),
      env,
    );

    expect(response.status).toBe(200);
    expect(mocks.getTemplatesWithUsageCount).toHaveBeenCalledWith(env.DB, undefined, {
      accountIds: ['account-1'],
      includeUnassigned: false,
    }, undefined, undefined);
  });

  it('一覧は当月・累計の実送信数を返す', async () => {
    mocks.getTemplatesWithUsageCount.mockResolvedValue({ items: [{
      id: 'tpl-1', line_account_id: 'account-1', name: '案内', category: 'general',
      message_type: 'text', message_content: '本文', question_json: null,
      question_status: 'published', folder_id: null, usage_count: 1,
      created_at: '2026-09-01', updated_at: '2026-09-01',
    }], total: 1 });
    mocks.getCarouselTapTotals.mockResolvedValue(new Map());
    mocks.getTemplateSendCounts.mockResolvedValue(new Map([[
      'tpl-1', { thisMonth: 12, total: 48 },
    ]]));

    const response = await makeApp().fetch(
      new Request('https://example.com/api/templates?account_id=account-1'),
      env,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      data: [{ id: 'tpl-1', monthlySendCount: 12, totalSendCount: 48 }],
    });
    expect(mocks.getTemplateSendCounts).toHaveBeenCalledWith(env.DB, ['tpl-1']);
  });

  it('中1: page/limit付きは共通一覧契約の形で返し、DBへ切り出しを渡す', async () => {
    mocks.getTemplatesWithUsageCount.mockResolvedValue({ items: [], total: 3 });
    mocks.getCarouselTapTotals.mockResolvedValue(new Map());
    const response = await makeApp().fetch(
      new Request('https://example.com/api/templates?account_id=account-1&page=2&limit=1'),
      env,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      data: {
        items: [],
        total: 3,
        limit: 1,
        sort: [
          { field: 'created_at', direction: 'desc' },
          { field: 'id', direction: 'asc' },
        ],
      },
    });
    expect(mocks.getTemplatesWithUsageCount).toHaveBeenCalledWith(env.DB, undefined, {
      accountIds: ['account-1'],
      includeUnassigned: false,
    }, { limit: 1, offset: 1 }, undefined);
  });

  it('中4: カード型・カルーセルの巨大な本文は422で断る', async () => {
    const hugeCarousel = JSON.stringify(Array.from({ length: 10 }, (_, index) => ({
      thumbnailImageUrl: `https://example.co.jp/${'a'.repeat(6000)}`,
      title: `パネル${index + 1}`,
      text: 'あ'.repeat(50),
      actions: [{ type: 'uri', label: '詳しく見る', uri: 'https://example.co.jp/' }],
    })));
    for (const messageContent of ['あ'.repeat(50001), hugeCarousel]) {
      const response = await makeApp().fetch(
        new Request('https://example.com/api/templates', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            accountId: 'account-1',
            name: '巨大',
            category: 'general',
            messageType: messageContent === hugeCarousel ? 'carousel' : 'flex',
            messageContent,
          }),
        }),
        env,
      );
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({ error: expect.stringContaining('大きすぎます') });
    }
    expect(mocks.createTemplate).not.toHaveBeenCalled();
  });
});

describe('テンプレートの作成・更新の返し', () => {
  const row = {
    id: 'tpl-1',
    name: '案内',
    category: 'general',
    message_type: 'text',
    message_content: 'こんにちは',
    question_json: null,
    question_status: 'published',
    folder_id: null,
    line_account_id: 'account-1',
    carousel_actions_json: null,
    carousel_tap_limit_mode: 'none',
    carousel_tap_limit_text: null,
    created_at: '2026-01-13T00:00:00.000Z',
    updated_at: '2026-01-13T00:00:00.000Z',
  };

  it.each([
    ['不正JSON', '{'], ['片方欠落', JSON.stringify({ originalContentUrl: 'https://example.com/a.png' })],
    ['非HTTPS', JSON.stringify({ originalContentUrl: 'http://example.com/a.png', previewImageUrl: 'https://example.com/b.png' })],
    ['data URL', JSON.stringify({ originalContentUrl: 'data:image/png,x', previewImageUrl: 'https://example.com/b.png' })],
    ['javascript URL', JSON.stringify({ originalContentUrl: 'javascript:alert(1)', previewImageUrl: 'https://example.com/b.png' })],
    ['壊れたURL', JSON.stringify({ originalContentUrl: 'https://', previewImageUrl: 'https://example.com/b.png' })],
  ])('画像テンプレートの%sを422で拒否する', async (_label, messageContent) => {
    const response = await makeApp().fetch(new Request('https://example.com/api/templates', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accountId: 'account-1', name: '画像', category: 'general', messageType: 'image', messageContent }) }), env);
    expect(response.status).toBe(422); expect(mocks.createTemplate).not.toHaveBeenCalled();
  });

  it('画像テンプレートのHTTPS URLは作成できる', async () => {
    const messageContent = JSON.stringify({
      originalContentUrl: 'https://assets.example.com/original.png',
      previewImageUrl: 'https://assets.example.com/preview.png',
    });
    mocks.createTemplate.mockResolvedValue({ ...row, message_type: 'image', message_content: messageContent });

    const response = await makeApp().fetch(new Request('https://example.com/api/templates', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId: 'account-1', name: '画像', category: 'general', messageType: 'image', messageContent }),
    }), env);

    expect(response.status).toBe(201);
    expect(mocks.createTemplate).toHaveBeenCalledTimes(1);
  });

  it('軽11: 作成(201)の返しは更新と同じ形（本文・更新日時を含む）', async () => {
    mocks.createTemplate.mockResolvedValue(row);
    const response = await makeApp().fetch(
      new Request('https://example.com/api/templates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accountId: 'account-1',
          name: '案内',
          category: 'general',
          messageType: 'text',
          messageContent: 'こんにちは',
        }),
      }),
      env,
    );
    expect(response.status).toBe(201);
    const body = (await response.json()) as { data: Record<string, unknown> };
    expect(body.data).toMatchObject({
      id: 'tpl-1',
      messageContent: 'こんにちは',
      createdAt: '2026-01-13T00:00:00.000Z',
      updatedAt: '2026-01-13T00:00:00.000Z',
    });
  });

  it('軽11: 更新の返しに作成日時・更新日時を含む', async () => {
    mocks.getTemplateById.mockResolvedValue(row);
    const response = await makeApp().fetch(
      new Request('https://example.com/api/templates/tpl-1', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: '案内（改）' }),
      }),
      env,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { data: Record<string, unknown> };
    expect(body.data).toMatchObject({
      id: 'tpl-1',
      messageContent: 'こんにちは',
      createdAt: '2026-01-13T00:00:00.000Z',
      updatedAt: '2026-01-13T00:00:00.000Z',
    });
  });
});
