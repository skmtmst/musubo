import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { liffActionFromUrl, type LiffAction, type VisitStampSettings } from '@line-crm/shared';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import type { Env } from '../worker-env.js';
import { saveStampCard } from '../services/visit-stamps.js';
import { listMessageReferences } from '../services/hq-templates/message-card-references.js';
import { resolveHqLiffActions } from '../services/hq-templates/liff-actions.js';
import { previewRichMenu } from '../services/hq-templates/rich-menu-preview.js';
import { collectFeatureImpact } from './feature-settings-definition-collect-feature-impact.js';
import { registerRestaurantSetupProgressRoutes } from './restaurant-setup-progress.js';
import { featureReadiness } from '../services/style-readiness.js';
import { findMediaReferences } from '../features/media/media-reference-guard.js';

const tenant = '00000000-0000-4000-8000-000000000001';
const authority = { tenantId: tenant, actorId: 'owner', role: 'owner', readOnly: false, accountScoped: false } as const;
const baseSettings: VisitStampSettings = {
  mode: 'visit',
  amountUnit: 1000,
  maxPerVisit: 5,
  firstVisitBonus: 0,
  expiryBasis: 'none',
  expiryMonths: null,
  timezone: 'Asia/Tokyo',
  slotCount: 10,
  multipliers: [],
  rankMultipliers: [],
  rewards: [{ id: 'goal', name: '10個の特典', stamps: 10 }],
};

describe('スタンプカードの現行版だけを見る各読み口', () => {
  let f: SqliteD1;

  beforeEach(() => {
    f = createTestD1({ foreignKeys: true });
    f.raw.prepare('INSERT OR IGNORE INTO tenants(id,name) VALUES (?,?)').run(tenant, '試験テナント');
    for (const [id, name] of [['source', '元店舗'], ['target', '配り先店舗'], ['detached', '対象外店舗']] as const) {
      f.raw
        .prepare(
          'INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id,liff_id) VALUES (?,?,?,?,?,?,?)',
        )
        .run(id, name, id, 'fixture', 'fixture', tenant, `liff-${id}`);
    }
    f.raw.exec(`
      INSERT INTO rt_organizations(id,account_id,name) VALUES ('org-target','target','飲食組織'),('org-detached','detached','別飲食組織');
      INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES
        ('store-target','org-target','配り先店舗','TARGET','target'),
        ('store-detached','org-detached','対象外店舗','DETACHED','detached');
    `);
  });

  afterEach(() => {
    f.raw.close();
  });

  async function readSetupStampReady(accountId: string, storeId: string): Promise<boolean> {
    const app = new Hono<Env>();
    app.use('*', async (c, next) => {
      c.set('staff', { id: 'owner', name: '管理者', role: 'owner', readOnly: false, tenantId: tenant });
      await next();
    });
    registerRestaurantSetupProgressRoutes(app);
    const res = await app.request(
      `https://localhost/api/restaurant-test/setup-progress?account_id=${accountId}&storeId=${storeId}`,
      { method: 'GET' },
      { DB: f.db } as Env['Bindings'],
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { moreGuide: { visitStampCard: boolean } } };
    return body.data.moreGuide.visitStampCard;
  }

  it('版を重ねたカードの名称・所属・背景画像の変更後も、統括参照・配布・影響数・準備状況・画像参照が現行版1件だけを見る', async () => {
    const sourceInitial = await saveStampCard(f.db, tenant, {
      name: '初期スタンプ',
      active: true,
      accountIds: ['source'],
      expectedVersion: 0,
      rewardRule: 'milestone',
      settings: { ...baseSettings, backgroundImageUrl: 'https://cdn.example.test/media/source/bg-v1.png' },
    });
    const sourceSecond = await saveStampCard(
      f.db,
      tenant,
      {
        name: '現行スタンプ',
        active: true,
        accountIds: ['source'],
        expectedVersion: sourceInitial.version,
        rewardRule: 'milestone',
        settings: { ...baseSettings, backgroundImageUrl: 'https://cdn.example.test/media/source/bg-v2.png' },
      },
      sourceInitial.id,
    );
    await saveStampCard(
      f.db,
      tenant,
      {
        name: '現行スタンプ',
        active: true,
        accountIds: ['source'],
        expectedVersion: sourceSecond.version,
        rewardRule: 'milestone',
        settings: { ...baseSettings, slotCount: 15, rewards: [{ id: 'goal', name: '15個の特典', stamps: 15 }], backgroundImageUrl: 'https://cdn.example.test/media/source/bg-v2.png' },
      },
      sourceInitial.id,
    );

    const targetInitial = await saveStampCard(f.db, tenant, {
      name: '初期スタンプ',
      active: true,
      accountIds: ['target', 'detached'],
      expectedVersion: 0,
      rewardRule: 'milestone',
      settings: baseSettings,
    });
    const targetSecond = await saveStampCard(
      f.db,
      tenant,
      {
        name: '現行スタンプ',
        active: true,
        accountIds: ['target'],
        expectedVersion: targetInitial.version,
        rewardRule: 'milestone',
        settings: baseSettings,
      },
      targetInitial.id,
    );
    await saveStampCard(
      f.db,
      tenant,
      {
        name: '現行スタンプ',
        active: true,
        accountIds: ['target'],
        expectedVersion: targetSecond.version,
        rewardRule: 'milestone',
        settings: { ...baseSettings, slotCount: 20, rewards: [{ id: 'goal', name: '20個の特典', stamps: 20 }] },
      },
      targetInitial.id,
    );

    const refs = (await listMessageReferences(f.db, authority)).filter(r => r.kind === 'visit_stamp');
    expect(refs).toEqual(
      [
        { id: sourceInitial.id, name: '現行スタンプ', accountName: '元店舗', kind: 'visit_stamp' },
        { id: targetInitial.id, name: '現行スタンプ', accountName: '配り先店舗', kind: 'visit_stamp' },
      ].sort((a, b) => a.id.localeCompare(b.id)),
    );

    for (const sourceCardId of [sourceInitial.id, sourceSecond.editionId]) {
      const action: LiffAction = { kind: 'visit_stamp', cardId: sourceCardId };
      const plan = await resolveHqLiffActions(f.db, authority, 'target', new Map([['stamp', action]]));
      expect(liffActionFromUrl(plan.targets.stamp)).toEqual({ kind: 'visit_stamp', cardId: targetInitial.id });
      await f.db.batch(plan.statements.map(s => f.db.prepare(s.sql).bind(...s.bindings)));
    }
    await expect(
      resolveHqLiffActions(f.db, authority, 'detached', new Map([['stamp', { kind: 'visit_stamp', cardId: sourceInitial.id }]])),
    ).rejects.toMatchObject({ code: 'REFERENCE_UNAVAILABLE' });

    const bucket = { head: vi.fn(async () => ({ size: 128, httpMetadata: { contentType: 'image/png' } })) };
    const preview = await previewRichMenu(
      f.db,
      authority,
      {
        name: 'メニュー',
        accountIds: ['target', 'detached'],
        definition: {
          schemaVersion: 1,
          richMenu: {
            id: 'rm-1',
            name: 'メニュー',
            chatBarText: '開く',
            size: 'large',
            defaultPageId: 'p1',
            pages: [
              {
                id: 'p1',
                name: '1ページ目',
                imageR2Key: `hq-templates/${tenant}/page1`,
                areas: [
                  {
                    id: 'a1',
                    bounds: { x: 0, y: 0, width: 100, height: 100 },
                    actionType: 'uri',
                    actionData: { cardId: sourceInitial.id },
                    intent: 'visit_stamp',
                    label: 'スタンプ',
                  },
                ],
              },
            ],
          },
        },
      },
      bucket as unknown as Pick<R2Bucket, 'head'>,
    );
    const stampRef = preview.references.find(r => r.kind === 'visit_stamp');
    expect(stampRef?.name).toBe('現行スタンプ');
    expect(stampRef?.accounts).toEqual([
      { accountId: 'target', accountName: '配り先店舗', status: 'available', targetId: targetInitial.id },
      { accountId: 'detached', accountName: '対象外店舗', status: 'missing', targetId: null },
    ]);

    const targetImpact = await collectFeatureImpact(f.db, 'target', 'visit_stamps');
    expect(targetImpact).toEqual([
      expect.objectContaining({ targetType: '有効な来店スタンプカード', count: 1, ids: [targetInitial.id] }),
    ]);
    expect(await collectFeatureImpact(f.db, 'detached', 'visit_stamps')).toEqual([]);

    expect(await readSetupStampReady('target', 'store-target')).toBe(true);
    expect(await readSetupStampReady('detached', 'store-detached')).toBe(false);

    expect((await featureReadiness(f.db, 'target', 'stamps')).ready).toBe(true);
    expect((await featureReadiness(f.db, 'detached', 'stamps')).ready).toBe(false);

    const oldImageRefs = await findMediaReferences(f.db, {
      tokens: ['media/source/bg-v1.png'],
      mediaId: 'm-v1',
      accountId: 'source',
      includeCovered: true,
    });
    expect(oldImageRefs.usages).toEqual([]);
    const currentImageRefs = await findMediaReferences(f.db, {
      tokens: ['media/source/bg-v2.png'],
      mediaId: 'm-v2',
      accountId: 'source',
      includeCovered: true,
    });
    expect(currentImageRefs.usages).toEqual([
      expect.objectContaining({ refKind: 'visit_stamp_card', refId: sourceInitial.id, name: '現行スタンプ' }),
    ]);
  });

  it('現行版を停止した時は退いた有効版が残っていても全読み口で停止扱いになる', async () => {
    const active = await saveStampCard(f.db, tenant, {
      name: '稼働スタンプ',
      active: true,
      accountIds: ['target'],
      expectedVersion: 0,
      rewardRule: 'milestone',
      settings: baseSettings,
    });
    await saveStampCard(
      f.db,
      tenant,
      {
        name: '稼働スタンプ',
        active: false,
        accountIds: ['target'],
        expectedVersion: active.version,
        rewardRule: 'milestone',
        settings: baseSettings,
      },
      active.id,
    );

    expect((await listMessageReferences(f.db, authority)).filter(r => r.kind === 'visit_stamp')).toEqual([]);
    await expect(
      resolveHqLiffActions(f.db, authority, 'target', new Map([['stamp', { kind: 'visit_stamp', cardId: active.id }]])),
    ).rejects.toMatchObject({ code: 'REFERENCE_UNAVAILABLE' });
    expect(await collectFeatureImpact(f.db, 'target', 'visit_stamps')).toEqual([]);
    expect(await readSetupStampReady('target', 'store-target')).toBe(false);
    expect((await featureReadiness(f.db, 'target', 'stamps')).ready).toBe(false);
  });
});
