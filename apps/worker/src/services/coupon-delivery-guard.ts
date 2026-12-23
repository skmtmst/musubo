import { listLineAccountsWithTenantStatus, auditEventStatement } from '@line-crm/db';
import { withLineMessageGuard } from '@line-crm/line-sdk';
import { CouponDeliveryBlockedError } from './coupon-delivery-error.js';
export { COUPON_DELIVERY_MESSAGE, CouponDeliveryBlockedError } from './coupon-delivery-error.js';
import { logger } from '@line-crm/shared/server';

type ObjectValue = Record<string, unknown>;
type CouponReason = 'unpublished' | 'unavailable' | 'lookup_failed';
const REASONS: Record<CouponReason, string> = {
  unpublished: '未公開のクーポンが含まれているため配信を見送りました。クーポンを公開してください。',
  unavailable: '配信先の店舗で利用できるクーポンを確認できないため配信を見送りました。',
  lookup_failed: 'クーポンの公開状態を確認できないため配信を見送りました。',
};
function object(value: unknown): value is ObjectValue {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

/** LINE の実際のカード（既に Flex へ変換されたものも含む）から、個別のクーポンを読む。 */
function referencedCoupons(value: unknown, ids: Set<string> = new Set()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) referencedCoupons(item, ids);
  } else if (object(value)) {
    if (value.type === 'uri') {
      const uri = value.uri ?? value.linkUri;
      if (typeof uri === 'string') {
        try {
          const url = new URL(uri);
          const id = url.searchParams.get('couponId');
          if (url.origin === 'https://liff.line.me' && url.searchParams.get('page') === 'coupons' && id) ids.add(id);
        } catch { /* 他のリンクの検査は従来の送信口に任せる。 */ }
      }
    }
    if (value.type === 'postback' && typeof value.data === 'string' && value.data.startsWith('coupon_use:')) {
      const id = value.data.slice('coupon_use:'.length).split(':')[0];
      if (id) ids.add(id);
    }
    for (const item of Object.values(value)) referencedCoupons(item, ids);
  }
  return ids;
}

function excludeBlockedMessages(messages: unknown[], blocked: ReadonlySet<string>): unknown[] {
  const allowed = (value: unknown) => ![...referencedCoupons(value)].some(id => blocked.has(id));
  return messages.flatMap(message => {
    if (!object(message)) return [message];
    let clean = { ...message };
    // クイックリプライに未公開のクーポンがあっても、本文と他のボタンを残す。
    if (object(clean.quickReply) && Array.isArray(clean.quickReply.items)) {
      const items = clean.quickReply.items.filter(allowed);
      if (items.length) clean.quickReply = { ...clean.quickReply, items };
      else delete clean.quickReply;
    }
    // 同じカルーセル内でも、問題のある吹き出しだけを外す。
    if (clean.type === 'flex' && object(clean.contents) && clean.contents.type === 'carousel' && Array.isArray(clean.contents.contents)) {
      const contents = clean.contents.contents.filter(allowed);
      if (!contents.length) return [];
      clean = { ...clean, contents: { ...clean.contents, contents } };
    } else if (clean.type === 'template' && object(clean.template) && Array.isArray(clean.template.columns)) {
      const columns = clean.template.columns.filter(allowed);
      if (!columns.length) return [];
      clean = { ...clean, template: { ...clean.template, columns } };
    }
    return allowed(clean) ? [clean] : [];
  });
}

type DeliveryScope = { accountId: string | null; tenantId: string | null };

/** 公開済みの版を持つクーポンは、公開停止・編集中も従来の配信処理に委ねる。 */
export async function filterCouponDelivery(
  db: D1Database,
  input: { messages: unknown[]; accountId?: string | null; resolveAccount?: () => Promise<DeliveryScope>; path: string; deliveryId?: string | null },
): Promise<unknown[]> {
  const ids = referencedCoupons(input.messages);
  if (!ids.size) return input.messages;

  let scope: DeliveryScope = { accountId: input.accountId ?? null, tenantId: null };
  const blocked = new Map<string, CouponReason>();
  try {
    if (input.resolveAccount) scope = await input.resolveAccount();
    const rows = scope.accountId
      ? await db.prepare(`SELECT id,published_version FROM broadcast_message_assets
          WHERE line_account_id=? AND kind='coupon' AND id IN (SELECT value FROM json_each(?))`)
        .bind(scope.accountId, JSON.stringify([...ids])).all<{ id: string; published_version: number }>()
      : { results: [] };
    const versions = new Map(rows.results.map(row => [row.id, row.published_version]));
    for (const id of ids) {
      const version = versions.get(id);
      if (version === undefined) blocked.set(id, 'unavailable');
      else if (version < 1) blocked.set(id, 'unpublished');
    }
  } catch {
    for (const id of ids) blocked.set(id, 'lookup_failed');
  }
  if (!blocked.size) return input.messages;

  // 送信先の店舗に属する監査へ、顧客・チャネルトークン・本文を含めずに記録する。
  try {
    if (scope.accountId && !scope.tenantId) {
      const account = await db.prepare('SELECT tenant_id FROM line_accounts WHERE id=?').bind(scope.accountId).first<{ tenant_id: string | null }>();
      scope.tenantId = account?.tenant_id ?? null;
    }
    const deliveryId = /^[0-9a-f-]{36}$/i.test(input.deliveryId ?? '') ? input.deliveryId! : null;
    const ownIds = [...blocked].filter(([,reason]) => reason === 'unpublished').map(([id]) => id);
    const reason = [...new Set(blocked.values())].map(value => REASONS[value]).join(' ');
    const sourceId = deliveryId ? `${deliveryId}:${scope.accountId ?? ''}`.slice(0,160) : null;
    await auditEventStatement(db, {
      category: 'business', action: 'coupon.delivery_skipped', targetKind: 'coupon',
      targetId: ownIds.length === 1 ? ownIds[0] : null, lineAccountId: scope.accountId,
      tenantId: scope.tenantId, actorPrincipalId: 'system:coupon-delivery', result: 'denied',
      sourceKind: sourceId ? 'coupon_delivery' : null, sourceId,
      reason, after: { endpoint: input.path, ...(ownIds.length > 1 ? { couponIds: ownIds } : {}) },
    }, sourceId ? {sql:'NOT EXISTS(SELECT 1 FROM audit_events WHERE source_kind=? AND source_id=?)',params:['coupon_delivery',sourceId]} : undefined).run();
  } catch {
    logger.warn('coupon.delivery_audit_failed', { count: blocked.size });
  }
  logger.warn('coupon.delivery_skipped', { count: blocked.size });
  return excludeBlockedMessages(input.messages, new Set(blocked.keys()));
}

/** HTTP・定期実行の SDK 送信も、互換プロキシと同じ検査を実際の LINE 送信直前に通す。 */
export function withCouponDeliveryGuard<T>(
  env: { DB: D1Database; LINE_CREDENTIAL_ENCRYPTION_KEY?: string } | undefined,
  work: () => T,
): T {
  if (!env?.DB) return work();
  // 店舗とチャネルトークンの対応は実行中に再利用する。クーポンの公開版は各送信時に読み直す。
  let accounts: ReturnType<typeof listLineAccountsWithTenantStatus> | undefined;
  return withLineMessageGuard(async ({ channelAccessToken, path, messages, retryKey }) => {
    const filtered = await filterCouponDelivery(env.DB, {
      path, messages, deliveryId: retryKey,
      resolveAccount: async () => {
        accounts ??= listLineAccountsWithTenantStatus(env.DB, env.LINE_CREDENTIAL_ENCRYPTION_KEY).catch(error => {
          accounts = undefined;
          throw error;
        });
        const account = (await accounts).find(row => row.channel_access_token === channelAccessToken);
        return { accountId: account?.id ?? null, tenantId: account?.tenant_id ?? null };
      },
    });
    if (messages.length && !filtered.length) {
      throw new CouponDeliveryBlockedError();
    }
    return filtered;
  }, work);
}
