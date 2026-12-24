import { describe, expect, it } from 'vitest';

const { deriveEcTagIds, derivePetTagIds, NEN_TAG, RankTagResolver } =
  await import('./nen-tag-sync.js');

function queryCaptureDb() {
  const queries: Array<{ sql: string; bindings: unknown[] }> = [];
  const db = {
    prepare(sql: string) {
      const query = { sql, bindings: [] as unknown[] };
      queries.push(query);
      return {
        bind(...bindings: unknown[]) {
          query.bindings = bindings;
          return this;
        },
        async all() { return { results: [] }; },
      };
    },
  } as unknown as D1Database;
  return { db, queries };
}

describe('NEN automatic tag rules', () => {
  const now = new Date('2026-08-11T03:00:00Z');

  it('replaces purchase-state tags from the current EC totals (rank tags come from the rank settings)', () => {
    const tags = deriveEcTagIds({
      customer_id: '33',
      orders_json: JSON.stringify([{ date: '2026-08-01T10:00:00+09:00', paymentMethod: 'Stripe credit card', items: [{ name: '毎日の鹿肉バランス4袋セット' }] }]),
      subscription_json: null,
      purchase_count: 3,
      purchase_amount: 52_000,
      member_rank: 'ゴールド会員',
    }, now);

    expect(tags).toEqual(expect.objectContaining(new Set([
      NEN_TAG.purchaseExperienced,
      NEN_TAG.purchaseRepeat,
      NEN_TAG.purchaseRecent30,
      NEN_TAG.purchase20k,
      NEN_TAG.purchase50k,
      NEN_TAG.paymentCard,
      NEN_TAG.productBalance,
      NEN_TAG.productSet,
    ])));
    expect(tags.has(NEN_TAG.rankSilver)).toBe(false);
    expect(tags.has(NEN_TAG.rankGold)).toBe(false);
    expect(tags.has(NEN_TAG.purchaseNone)).toBe(false);
  });

  it('ランクのタグはECのキーと設定が一致した場合に選ぶ', async () => {
    const settings = new Map<string, Array<Record<string, unknown>>>();
    const db = {
      prepare(sql: string) {
        return {
          bind(...bindings: unknown[]) {
            return {
              async all() {
                if (sql.includes('FROM nen_rank_settings')) return { results: settings.get(String(bindings[0])) ?? [] };
                return { results: [] };
              },
              async first() { return null; },
              async run() { return { meta: { changes: 0 } }; },
            };
          },
        };
      },
    } as unknown as D1Database;
    settings.set('account-custom', [
      { rank_key: 'regular', name: 'レギュラー', annual_threshold_yen: 0, mile_rate_percent: 1, tag_id: NEN_TAG.rankBasic },
      { rank_key: 'vip', name: 'VIP', annual_threshold_yen: 50_000, mile_rate_percent: 5, tag_id: 'tag-vip' },
    ]);
    const resolver = new RankTagResolver(db);
    const snapshot = (annual: number, key: string | null, purchase = 0) => ({
      customer_id: '1', orders_json: '[]', subscription_json: null, purchase_count: 1, purchase_amount: purchase,
      member_rank: '会員', annual_miles_yen: annual, member_rank_key: key,
    });

    expect(await resolver.desiredTagId('account-default', snapshot(72_400, null))).toBeNull();
    expect(await resolver.desiredTagId('account-default', snapshot(0, 'platinum'))).toBeNull();
    expect(await resolver.desiredTagId('account-default', null)).toBeNull();
    expect(await resolver.desiredTagId('account-custom', snapshot(60_000, null))).toBeNull();
    expect(await resolver.desiredTagId('account-custom', snapshot(0, 'vip'))).toBe('tag-vip');
    expect(await resolver.managedTagIds('account-custom')).toEqual(expect.arrayContaining([NEN_TAG.rankBasic, NEN_TAG.rankPlatinum, 'tag-vip']));
  });

  it('detects subscription status and a date within seven days', () => {
    const tags = deriveEcTagIds({
      customer_id: '33', orders_json: '[]', purchase_count: 0, purchase_amount: 0,
      member_rank: '会員',
      subscription_json: JSON.stringify({ contracts: [{ status: '契約中', next_shipping_date: '2026-08-17', items: [{ name: '鹿肉ミンチ定期便' }] }] }),
    }, now);

    expect(tags.has(NEN_TAG.subscriptionActive)).toBe(true);
    expect(tags.has(NEN_TAG.subscriptionNext7d)).toBe(true);
    expect(tags.has(NEN_TAG.subscriptionNone)).toBe(false);
    expect(tags.has(NEN_TAG.productSubscription)).toBe(true);
    expect(tags.has(NEN_TAG.productMince)).toBe(true);
  });

  it('aggregates multiple pets, birthday periods, size, age and concerns', () => {
    const tags = derivePetTagIds([
      { animal_type: 'dog', birthday: '2015-08-20', weight_kg: 8, concerns: '["tear_stain","allergy"]', image_url: 'https://example.com/dog.jpg' },
      { animal_type: 'cat', birthday: '2025-09-01', weight_kg: 4, concerns: '["weight"]', image_url: null },
    ], now);

    for (const tag of [
      NEN_TAG.petRegistered, NEN_TAG.petMultiple, NEN_TAG.petDog, NEN_TAG.petCat,
      NEN_TAG.petDogAndCat, NEN_TAG.petSmallDog, NEN_TAG.petSenior,
      NEN_TAG.petBirthdayThisMonth, NEN_TAG.petBirthdayNextMonth, NEN_TAG.petPhoto,
      NEN_TAG.concernTear, NEN_TAG.concernAllergy, NEN_TAG.concernWeight,
    ]) expect(tags.has(tag)).toBe(true);
    expect(tags.has(NEN_TAG.petUnregistered)).toBe(false);
  });

  it('marks a user with no pets as unregistered', () => {
    expect(derivePetTagIds([], now)).toEqual(new Set([NEN_TAG.petUnregistered]));
  });
});

it('does not infer rank tags when EC does not provide a rank key', async () => {
  const { db } = queryCaptureDb();
  const resolver = new RankTagResolver(db);
  expect(await resolver.desiredTagId('account-1', {
    customer_id: 'customer', orders_json: '[]', subscription_json: null,
    purchase_count: 1, purchase_amount: 150000, member_rank: '', member_rank_key: null,
  })).toBeNull();
});
