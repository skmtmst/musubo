import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { convertBroadcastAsset } from '@line-crm/shared';
import { LineClient, type Message } from '@line-crm/line-sdk';
import { withCouponDeliveryGuard } from '../services/coupon-delivery-guard.js';
import { buildMessages, parseBroadcastMessageParts } from '../features/broadcasts/broadcast-message-set.js';
import type { Env } from '../worker-env.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { lineProxy } from './line-proxy.js';

let fixture: SqliteD1;
const accountId = 'coupon-store';
const token = 'fixture-coupon-token';
const payload = {
  title: '完成したクーポン', description: '割引',
  startsAt: '2026-01-01T00:00', endsAt: '2027-01-01T00:00',
};

function card(id: string) {
  const converted = convertBroadcastAsset('coupon', payload.title, { ...payload, assetId: id });
  if (!converted.ok) throw new Error(converted.error);
  return { type: 'flex', altText: converted.message.altText ?? payload.title, contents: JSON.parse(converted.message.messageContent.replaceAll('{{liff_id}}', 'fixture-liff')) } as Message;
}

function seedCoupon(id: string, published: number, stopped: string | null = null, owner = accountId) {
  fixture.raw.prepare(`INSERT INTO broadcast_message_assets
    (id,line_account_id,kind,name,payload_json,published_version,coupon_stopped_at,created_at,updated_at)
    VALUES (?,?, 'coupon',?,?,?,?,datetime('now'),datetime('now'))`).run(id, owner, payload.title, JSON.stringify(payload), published, stopped);
}

beforeEach(() => {
  fixture = createTestD1();
  fixture.raw.prepare("INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token) VALUES(?, '店', 'channel', 'fixture-secret', ?)").run(accountId, token);
});
afterEach(() => { vi.unstubAllGlobals(); fixture.raw.close(); });

describe('完成済みの未公開クーポンを送信直前で止める', () => {
  it('互換プロキシは完成済み下書きだけを送ろうとしてもLINEへ出さない', async () => {
    seedCoupon('draft', 0);
    const upstream = vi.fn(async () => Response.json({}));
    vi.stubGlobal('fetch', upstream);
    const app = new Hono<Env>();
    app.route('/', lineProxy);
    const response = await app.request('/line-api/v2/bot/message/reply', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ replyToken: 'fixture-reply', messages: [card('draft')] }),
    }, { DB: fixture.db } as Env['Bindings']);
    expect(response.status).toBe(422);
    expect(upstream).not.toHaveBeenCalled();
    expect(fixture.raw.prepare("SELECT result,reason FROM audit_events WHERE action='coupon.delivery_skipped'").get()).toMatchObject({ result: 'denied', reason: expect.stringContaining('未公開') });
  });


  it('店舗一斉配信の変換済み吹き出しをプロキシで送り、未公開の吹き出しのみ除外する', async () => {
    seedCoupon('draft', 0);
    seedCoupon('published', 1);
    const messages = buildMessages(parseBroadcastMessageParts({
      messageType: 'text', messageContent: '',
      messageBubbles: [
        { id: 'draft', type: 'coupon', content: { ...payload, assetId: 'draft' } },
        { id: 'published', type: 'coupon', content: { ...payload, assetId: 'published' } },
        { id: 'text', type: 'text', content: { text: 'ご案内' } },
      ],
    }));
    const upstream = vi.fn(async (_url: string, _init: RequestInit) => Response.json({}));
    vi.stubGlobal('fetch', upstream);
    const app = new Hono<Env>();
    app.route('/', lineProxy);
    const response = await app.request('/line-api/v2/bot/message/reply', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ replyToken: 'fixture-reply', messages }),
    }, { DB: fixture.db } as Env['Bindings']);
    expect(response.status).toBe(200);
    expect(JSON.parse(String(upstream.mock.calls[0][1].body)).messages).toEqual(messages.slice(1));
    expect(fixture.raw.prepare("SELECT target_id FROM audit_events WHERE action='coupon.delivery_skipped'").all()).toEqual([{ target_id: 'draft' }]);
  });

  it.each(['push', 'reply', 'multicast', 'broadcast'] as const)('SDK の %s も未公開だけなら送らない', async method => {
    seedCoupon('draft', 0);
    const transport = vi.fn(async () => Response.json({}));
    const client = new LineClient(token, { transport });
    const messages = [card('draft')];
    const send = () => {
      switch (method) {
        case 'push': return client.pushMessage('fixture-user', messages);
        case 'reply': return client.replyMessage('fixture-reply', messages);
        case 'multicast': return client.multicast(['fixture-user'], messages);
        case 'broadcast': return client.broadcast(messages);
      }
    };
    await expect(withCouponDeliveryGuard({ DB: fixture.db }, send)).rejects.toMatchObject({ status: 422 });
    expect(transport).not.toHaveBeenCalled();
  });

  it('公開済み・公開停止・公開版を持つ編集中と他の吹き出しを送り、未公開だけを外す', async () => {
    seedCoupon('draft', 0);
    seedCoupon('published', 1);
    seedCoupon('stopped', 1, '2026-12-01');
    seedCoupon('editing', 1);
    fixture.raw.prepare("UPDATE broadcast_message_assets SET draft_payload_json='{}',draft_revision=1 WHERE id='editing'").run();
    const text = { type: 'text', text: 'ご案内' } as const;
    const transport = vi.fn(async (_url: string, _init: RequestInit) => Response.json({}));
    const client = new LineClient(token, { transport });
    const draft = card('draft') as Extract<Message, {type:'flex'}>;
    const published = card('published') as Extract<Message, {type:'flex'}>;
    const carousel = { type: 'flex', altText: '複数', contents: { type: 'carousel', contents: [draft.contents, published.contents] } } as Message;
    const original = [text, draft, carousel, card('stopped'), card('editing')];
    await withCouponDeliveryGuard({ DB: fixture.db }, () => client.pushMessage('fixture-user', original));
    const sent = JSON.parse(String(transport.mock.calls[0][1].body)).messages;
    expect(sent).toEqual([text, { ...carousel, contents: { type: 'carousel', contents: [published.contents] } }, card('stopped'), card('editing')]);
    expect(original).toHaveLength(5);
    expect(fixture.raw.prepare("SELECT target_id FROM audit_events WHERE action='coupon.delivery_skipped'").all()).toEqual([{target_id:'draft'}]);
  });

  it('別店舗のクーポンは除外し、その店舗への別の送信は続けられる', async () => {
    fixture.raw.prepare("INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token) VALUES('other','別店舗','other-channel','fixture-secret','other-token')").run();
    seedCoupon('other-coupon', 1, null, 'other');
    const transport = vi.fn(async (_url: string, _init: RequestInit) => Response.json({}));
    const client = new LineClient(token, { transport });
    const other = new LineClient('other-token', { transport });
    const text = { type: 'text', text: 'ご案内' } as const;
    await withCouponDeliveryGuard({ DB: fixture.db }, async () => {
      await client.pushMessage('fixture-user', [text, card('other-coupon')]);
      await other.pushMessage('other-user', [card('other-coupon')]);
    });
    expect(JSON.parse(String(transport.mock.calls[0][1].body)).messages).toEqual([text]);
    expect(JSON.parse(String(transport.mock.calls[1][1].body)).messages).toEqual([card('other-coupon')]);
  });
});

it('同じ送信キーで未公開クーポンが複数あっても見送りの監査は一件', async () => {
  seedCoupon('draft-a',0);
  seedCoupon('draft-b',0);
  const transport=vi.fn(async()=>Response.json({}));
  const client=new LineClient(token,{transport});
  const key=crypto.randomUUID();
  const send=()=>withCouponDeliveryGuard({DB:fixture.db},()=>client.pushMessage('mock',[card('draft-a'),card('draft-b')],key));
  await expect(send()).rejects.toMatchObject({status:422});
  await expect(send()).rejects.toMatchObject({status:422});
  expect(transport).not.toHaveBeenCalled();
  expect(fixture.raw.prepare("SELECT source_kind,source_id FROM audit_events WHERE action='coupon.delivery_skipped'").all()).toEqual([{source_kind:'coupon_delivery',source_id:`${key}:${accountId}`}]);
});
