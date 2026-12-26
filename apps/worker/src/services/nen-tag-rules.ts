/** NEN の自動タグの規則。どの友だちに、どのタグが付いているはずかを決める。付け外しはしない。 */
import { logger } from '@line-crm/shared/server';
import { daysUntil } from './nen-date-window.js';
import * as dbPackage from '@line-crm/db';
import type { NenRankSetting } from '@line-crm/db';

export const NEN_TAG = {
  member: 'nen-tag-member-nen',
  lineLinked: 'nen-tag-member-line-linked',
  ecLinked: 'nen-tag-member-ec-linked',
  rankBasic: 'nen-tag-member-rank-basic',
  rankSilver: 'nen-tag-member-rank-silver',
  rankGold: 'nen-tag-member-rank-gold',
  rankPlatinum: 'nen-tag-member-rank-platinum',
  purchaseNone: 'nen-tag-purchase-none',
  purchaseFirst: 'nen-tag-purchase-first',
  purchaseExperienced: 'nen-tag-purchase-experienced',
  purchaseRepeat: 'nen-tag-purchase-repeat',
  purchaseRecent30: 'nen-tag-purchase-recent-30',
  purchaseRecent90: 'nen-tag-purchase-recent-90',
  purchaseDormant: 'nen-tag-purchase-dormant',
  purchase20k: 'nen-tag-purchase-total-20k',
  purchase50k: 'nen-tag-purchase-total-50k',
  purchase100k: 'nen-tag-purchase-total-100k',
  paymentAmazon: 'nen-tag-payment-amazon-pay',
  paymentCard: 'nen-tag-payment-card',
  paymentBank: 'nen-tag-payment-bank',
  subscriptionNone: 'nen-tag-subscription-none',
  subscriptionActive: 'nen-tag-subscription-active',
  subscriptionPaused: 'nen-tag-subscription-paused',
  subscriptionCancelled: 'nen-tag-subscription-cancelled',
  subscriptionFailed: 'nen-tag-subscription-failed',
  subscriptionNext7d: 'nen-tag-subscription-next-7d',
  petUnregistered: 'nen-tag-pet-unregistered',
  petRegistered: 'nen-tag-pet-registered',
  petMultiple: 'nen-tag-pet-multiple',
  petDog: 'nen-tag-pet-dog',
  petCat: 'nen-tag-pet-cat',
  petDogAndCat: 'nen-tag-pet-dog-and-cat',
  petSmallDog: 'nen-tag-pet-small-dog',
  petMediumDog: 'nen-tag-pet-medium-dog',
  petLargeDog: 'nen-tag-pet-large-dog',
  petYoung: 'nen-tag-pet-young',
  petAdult: 'nen-tag-pet-adult',
  petSenior: 'nen-tag-pet-senior',
  petBirthdayThisMonth: 'nen-tag-pet-birthday-this-month',
  petBirthdayNextMonth: 'nen-tag-pet-birthday-next-month',
  petPhoto: 'nen-tag-pet-profile-photo',
  concernTear: 'nen-tag-concern-tear-stain',
  concernCoat: 'nen-tag-concern-coat',
  concernAllergy: 'nen-tag-concern-allergy',
  concernAppetite: 'nen-tag-concern-appetite',
  concernStool: 'nen-tag-concern-stool',
  concernWeight: 'nen-tag-concern-weight',
  concernOther: 'nen-tag-concern-other',
  healthDiary: 'nen-tag-health-diary',
  healthWeightLog: 'nen-tag-health-weight-log',
  healthHeartLog: 'nen-tag-health-heart-log',
  healthBreathLog: 'nen-tag-health-breath-log',
  healthAppetiteCheck: 'nen-tag-health-appetite-check',
  healthStoolCheck: 'nen-tag-health-stool-check',
  healthWeightCheck: 'nen-tag-health-weight-check',
  interestVenison: 'nen-tag-interest-venison',
  interestPetFood: 'nen-tag-interest-pet-food',
  interestHealth: 'nen-tag-interest-health',
  interestTear: 'nen-tag-interest-tear-stain',
  interestAllergy: 'nen-tag-interest-allergy',
  interestSkinCoat: 'nen-tag-interest-skin-coat',
  interestWeight: 'nen-tag-interest-weight',
  interestSenior: 'nen-tag-interest-senior',
  actionPhotoPosted: 'nen-tag-action-photo-posted',
  actionPhotoReview: 'nen-tag-action-photo-review',
  actionPhotoApproved: 'nen-tag-action-photo-approved',
  actionDiaryContinued: 'nen-tag-action-diary-continued',
  deliveryOrder: 'nen-tag-delivery-order',
  deliveryShipped: 'nen-tag-delivery-shipped',
  deliveryArrival: 'nen-tag-delivery-arrival',
  deliveryReview: 'nen-tag-delivery-review',
  deliveryRecommendation: 'nen-tag-delivery-recommendation',
  deliveryColumn: 'nen-tag-delivery-column',
  deliveryBirthday: 'nen-tag-delivery-birthday',
  deliveryOptout: 'nen-tag-delivery-optout',
  productMince: 'nen-tag-product-mince',
  productRib: 'nen-tag-product-rib',
  productBalance: 'nen-tag-product-balance',
  productTreat: 'nen-tag-product-treat',
  productSet: 'nen-tag-product-set',
  productSingle: 'nen-tag-product-single',
  productTrial: 'nen-tag-product-trial',
  productSubscription: 'nen-tag-product-subscription',
} as const;

export type Snapshot = {
  customer_id: string | null;
  orders_json: string;
  subscription_json: string | null;
  purchase_count: number;
  purchase_amount: number;
  member_rank: string;
  /** ECが計算した通年（1〜12月の購入額）。届いていなければ 0。 */
  annual_miles_yen?: number | null;
  /** ECが計算したランクのキー。届いていなければ null（通年としきい値から求める）。 */
  member_rank_key?: string | null;
};

export type Pet = {
  animal_type: string;
  birthday: string | null;
  weight_kg: number | null;
  concerns: string;
  image_url: string | null;
};

type Order = {
  date?: string | null;
  paymentMethod?: string | null;
  items?: Array<{ name?: string | null }>;
};

export const RANK_TAGS = [NEN_TAG.rankBasic, NEN_TAG.rankSilver, NEN_TAG.rankGold, NEN_TAG.rankPlatinum];
const PURCHASE_STATE_TAGS = [NEN_TAG.purchaseNone, NEN_TAG.purchaseFirst, NEN_TAG.purchaseExperienced, NEN_TAG.purchaseRepeat];
const PURCHASE_RECENCY_TAGS = [NEN_TAG.purchaseRecent30, NEN_TAG.purchaseRecent90, NEN_TAG.purchaseDormant];
const SUBSCRIPTION_STATE_TAGS = [
  NEN_TAG.subscriptionNone, NEN_TAG.subscriptionActive, NEN_TAG.subscriptionPaused,
  NEN_TAG.subscriptionCancelled, NEN_TAG.subscriptionFailed, NEN_TAG.subscriptionNext7d,
];
export const PET_STATE_TAGS = [
  NEN_TAG.petUnregistered, NEN_TAG.petRegistered, NEN_TAG.petMultiple, NEN_TAG.petDog,
  NEN_TAG.petCat, NEN_TAG.petDogAndCat, NEN_TAG.petSmallDog, NEN_TAG.petMediumDog,
  NEN_TAG.petLargeDog, NEN_TAG.petYoung, NEN_TAG.petAdult, NEN_TAG.petSenior,
  NEN_TAG.petBirthdayThisMonth, NEN_TAG.petBirthdayNextMonth, NEN_TAG.petPhoto,
  NEN_TAG.concernTear, NEN_TAG.concernCoat, NEN_TAG.concernAllergy, NEN_TAG.concernAppetite,
  NEN_TAG.concernStool, NEN_TAG.concernWeight, NEN_TAG.concernOther,
  NEN_TAG.interestTear, NEN_TAG.interestAllergy, NEN_TAG.interestSkinCoat,
  NEN_TAG.interestWeight, NEN_TAG.interestSenior,
];
export const HEALTH_STATE_TAGS = [
  NEN_TAG.healthDiary, NEN_TAG.healthWeightLog, NEN_TAG.healthHeartLog, NEN_TAG.healthBreathLog,
  NEN_TAG.healthAppetiteCheck, NEN_TAG.healthStoolCheck, NEN_TAG.healthWeightCheck,
  NEN_TAG.interestHealth, NEN_TAG.actionDiaryContinued,
];
export const PHOTO_STATE_TAGS = [NEN_TAG.actionPhotoPosted, NEN_TAG.actionPhotoReview, NEN_TAG.actionPhotoApproved];
export const DELIVERY_ELIGIBILITY_TAGS = [
  NEN_TAG.deliveryOrder, NEN_TAG.deliveryShipped, NEN_TAG.deliveryArrival,
  NEN_TAG.deliveryReview, NEN_TAG.deliveryRecommendation, NEN_TAG.deliveryColumn,
  NEN_TAG.deliveryBirthday,
];
export const EC_STATE_TAGS = [
  NEN_TAG.member, NEN_TAG.lineLinked, NEN_TAG.ecLinked,
  ...PURCHASE_STATE_TAGS, ...PURCHASE_RECENCY_TAGS,
  NEN_TAG.purchase20k, NEN_TAG.purchase50k, NEN_TAG.purchase100k,
  NEN_TAG.paymentAmazon, NEN_TAG.paymentCard, NEN_TAG.paymentBank,
  ...SUBSCRIPTION_STATE_TAGS,
  NEN_TAG.interestVenison, NEN_TAG.interestPetFood,
  NEN_TAG.productMince, NEN_TAG.productRib, NEN_TAG.productBalance, NEN_TAG.productTreat,
  NEN_TAG.productSet, NEN_TAG.productSingle, NEN_TAG.productTrial, NEN_TAG.productSubscription,
];
export const ALL_REFRESH_TAGS = [...new Set([
  ...EC_STATE_TAGS,
  ...RANK_TAGS,
  ...PET_STATE_TAGS,
  ...HEALTH_STATE_TAGS,
  ...PHOTO_STATE_TAGS,
  ...DELIVERY_ELIGIBILITY_TAGS,
  NEN_TAG.deliveryOptout,
])];

function parseJson<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try { return JSON.parse(value) as T; } catch { return fallback; }
}

function daysSince(value: string | null | undefined, now: Date): number | null {
  if (!value) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? Math.floor((now.getTime() - time) / 86_400_000) : null;
}

function productTags(nameValue: unknown): string[] {
  const name = String(nameValue || '').replaceAll(/\s+/g, '');
  const tags = new Set<string>();
  if (/ミンチ/.test(name)) tags.add(NEN_TAG.productMince);
  if (/アバラ骨|あばら骨|肋骨/.test(name)) tags.add(NEN_TAG.productRib);
  if (/毎日の鹿肉バランス|鹿肉バランス/.test(name)) tags.add(NEN_TAG.productBalance);
  if (/おやつ|ジャーキー/.test(name)) tags.add(NEN_TAG.productTreat);
  if (/セット/.test(name)) tags.add(NEN_TAG.productSet);
  if (/お試し|トライアル/.test(name)) tags.add(NEN_TAG.productTrial);
  if (/定期/.test(name)) tags.add(NEN_TAG.productSubscription);
  if (!tags.size || (!/セット|お試し|トライアル|定期/.test(name) && tags.size > 0)) tags.add(NEN_TAG.productSingle);
  return [...tags];
}

export function deriveEcTagIds(snapshot: Snapshot | null, now = new Date()): Set<string> {
  const desired = new Set<string>([NEN_TAG.member, NEN_TAG.lineLinked]);
  if (!snapshot) {
    desired.add(NEN_TAG.purchaseNone);
    desired.add(NEN_TAG.subscriptionNone);
    return desired;
  }
  if (snapshot.customer_id) desired.add(NEN_TAG.ecLinked);

  const amount = Math.max(0, Number(snapshot.purchase_amount || 0));
  const count = Math.max(0, Number(snapshot.purchase_count || 0));
  if (count === 0) desired.add(NEN_TAG.purchaseNone);
  if (count === 1) desired.add(NEN_TAG.purchaseFirst);
  if (count > 0) desired.add(NEN_TAG.purchaseExperienced);
  if (count >= 2) desired.add(NEN_TAG.purchaseRepeat);
  if (amount >= 20_000) desired.add(NEN_TAG.purchase20k);
  if (amount >= 50_000) desired.add(NEN_TAG.purchase50k);
  if (amount >= 100_000) desired.add(NEN_TAG.purchase100k);

  const orders = parseJson<Order[]>(snapshot.orders_json, []);
  const latestDays = orders
    .map((order) => daysSince(order.date, now))
    .filter((value): value is number => value !== null && value >= 0)
    .sort((left, right) => left - right)[0];
  if (latestDays !== undefined) desired.add(latestDays <= 30 ? NEN_TAG.purchaseRecent30 : latestDays <= 90 ? NEN_TAG.purchaseRecent90 : NEN_TAG.purchaseDormant);
  for (const order of orders) {
    const payment = String(order.paymentMethod || '').toLowerCase();
    if (/amazon/.test(payment)) desired.add(NEN_TAG.paymentAmazon);
    if (/card|credit|クレジット|stripe/.test(payment)) desired.add(NEN_TAG.paymentCard);
    if (/bank|銀行|振込/.test(payment)) desired.add(NEN_TAG.paymentBank);
    for (const item of order.items || []) for (const tag of productTags(item.name)) desired.add(tag);
  }
  if (orders.length) {
    desired.add(NEN_TAG.interestVenison);
    desired.add(NEN_TAG.interestPetFood);
  }

  const subscription = parseJson<{ contracts?: Array<Record<string, unknown>> } | Record<string, unknown> | null>(snapshot.subscription_json, null);
  const contracts = Array.isArray(subscription && 'contracts' in subscription ? subscription.contracts : null)
    ? subscription!.contracts as Array<Record<string, unknown>>
    : subscription ? [subscription as Record<string, unknown>] : [];
  if (!contracts.length) desired.add(NEN_TAG.subscriptionNone);
  for (const contract of contracts) {
    const status = `${String(contract.status || '')} ${String(contract.status_code || '')}`.toLowerCase();
    if (/決済|failed|payment_failed|past_due/.test(status)) desired.add(NEN_TAG.subscriptionFailed);
    else if (/解約|cancel/.test(status)) desired.add(NEN_TAG.subscriptionCancelled);
    else if (/休止|pause|suspend/.test(status)) desired.add(NEN_TAG.subscriptionPaused);
    else if (/契約|active|継続|稼働/.test(status)) desired.add(NEN_TAG.subscriptionActive);
    const upcoming = [contract.next_shipping_date, contract.next_charge_date]
      .map((value) => daysUntil(value, now))
      .some((days) => days !== null && days >= 0 && days <= 7);
    if (upcoming) desired.add(NEN_TAG.subscriptionNext7d);
    for (const item of Array.isArray(contract.items) ? contract.items : []) {
      desired.add(NEN_TAG.productSubscription);
      for (const tag of productTags((item as Record<string, unknown>).name)) desired.add(tag);
    }
  }
  return desired;
}

function ageYears(birthday: string, now: Date): number | null {
  const birth = new Date(`${birthday}T00:00:00+09:00`);
  if (!Number.isFinite(birth.getTime())) return null;
  let age = now.getFullYear() - birth.getFullYear();
  if (now.getMonth() < birth.getMonth() || (now.getMonth() === birth.getMonth() && now.getDate() < birth.getDate())) age -= 1;
  return age;
}

export function derivePetTagIds(pets: Pet[], now = new Date()): Set<string> {
  const desired = new Set<string>();
  if (!pets.length) {
    desired.add(NEN_TAG.petUnregistered);
    return desired;
  }
  desired.add(NEN_TAG.petRegistered);
  if (pets.length >= 2) desired.add(NEN_TAG.petMultiple);
  const hasDog = pets.some((pet) => pet.animal_type === 'dog');
  const hasCat = pets.some((pet) => pet.animal_type === 'cat');
  if (hasDog) desired.add(NEN_TAG.petDog);
  if (hasCat) desired.add(NEN_TAG.petCat);
  if (hasDog && hasCat) desired.add(NEN_TAG.petDogAndCat);
  const currentMonth = now.getMonth() + 1;
  const nextMonth = currentMonth === 12 ? 1 : currentMonth + 1;
  const concernMap: Record<string, [string, string?]> = {
    tear_stain: [NEN_TAG.concernTear, NEN_TAG.interestTear],
    coat: [NEN_TAG.concernCoat, NEN_TAG.interestSkinCoat],
    allergy: [NEN_TAG.concernAllergy, NEN_TAG.interestAllergy],
    appetite: [NEN_TAG.concernAppetite], stool: [NEN_TAG.concernStool],
    weight: [NEN_TAG.concernWeight, NEN_TAG.interestWeight], other: [NEN_TAG.concernOther],
  };
  for (const pet of pets) {
    if (pet.image_url) desired.add(NEN_TAG.petPhoto);
    if (pet.animal_type === 'dog' && Number.isFinite(pet.weight_kg)) {
      const weight = Number(pet.weight_kg);
      desired.add(weight <= 10 ? NEN_TAG.petSmallDog : weight <= 25 ? NEN_TAG.petMediumDog : NEN_TAG.petLargeDog);
    }
    if (pet.birthday) {
      const age = ageYears(pet.birthday, now);
      if (age !== null) desired.add(age < 1 ? NEN_TAG.petYoung : age >= 7 ? NEN_TAG.petSenior : NEN_TAG.petAdult);
      if (age !== null && age >= 7) desired.add(NEN_TAG.interestSenior);
      // 誕生日は月日だけ（MM-DD）の形もあるので、最後5桁から月を取る。
      const month = Number(pet.birthday.slice(-5, -3));
      if (month === currentMonth) desired.add(NEN_TAG.petBirthdayThisMonth);
      if (month === nextMonth) desired.add(NEN_TAG.petBirthdayNextMonth);
    }
    for (const concern of parseJson<string[]>(pet.concerns, [])) {
      for (const tag of concernMap[concern] || []) if (tag) desired.add(tag);
    }
  }
  return desired;
}

/** ECのランクキーに一致する設定だけをタグの付け替えに使う。 */
type RankTagLookup = Pick<NenRankSetting, 'rank_key' | 'name' | 'annual_threshold_yen' | 'mile_rate_percent' | 'tag_id'>;

async function loadRankSettings(db: D1Database, lineAccountId: string): Promise<RankTagLookup[]> {
  {
    const loader = (dbPackage as { getNenRankSettings?: (db: D1Database, id: string) => Promise<NenRankSetting[]> }).getNenRankSettings;
    if (typeof loader !== 'function') return [];
    const ranks = await loader(db, lineAccountId);
    if (!ranks.length) logger.warn('nen_tag_refresh.rank_unconfigured');
    return ranks;
  }
}

export class RankTagResolver {
  private readonly cache = new Map<string, RankTagLookup[]>();

  constructor(private readonly db: D1Database) {}

  async ranksFor(lineAccountId: string | null): Promise<RankTagLookup[]> {
    const key = lineAccountId ?? '';
    const cached = this.cache.get(key);
    if (cached) return cached;
    const ranks = lineAccountId ? await loadRankSettings(this.db, lineAccountId) : [];
    const lookup = ranks;
    this.cache.set(key, lookup);
    return lookup;
  }

  /** このアカウントで付け替え対象になるランクタグ全部（既存の4つ＋設定で作ったもの）。 */
  async managedTagIds(lineAccountId: string | null): Promise<string[]> {
    const ranks = await this.ranksFor(lineAccountId);
    return [...new Set([...RANK_TAGS, ...ranks.map((rank) => rank.tag_id).filter((id): id is string => Boolean(id))])];
  }

  async desiredTagId(lineAccountId: string | null, snapshot: Snapshot | null): Promise<string | null> {
    const ranks = await this.ranksFor(lineAccountId);
    const key = snapshot?.member_rank_key?.trim();
    return key ? ranks.find((rank) => rank.rank_key === key)?.tag_id ?? null : null;
  }
}

export type HealthLog = {
  pet_id: string;
  logged_on: string;
  weight_kg: number | null;
  heart_rate_bpm: number | null;
  respiratory_rate_bpm: number | null;
};

export function deriveHealthTagIds(
  logs: HealthLog[],
  flags: Array<{ flag_type: string }>,
  now = new Date(),
): Set<string> {
  const desired = new Set<string>();
  if (logs.length) {
    desired.add(NEN_TAG.healthDiary);
    desired.add(NEN_TAG.interestHealth);
  }
  if (logs.some((log) => log.weight_kg !== null)) desired.add(NEN_TAG.healthWeightLog);
  if (logs.some((log) => log.heart_rate_bpm !== null)) desired.add(NEN_TAG.healthHeartLog);
  if (logs.some((log) => log.respiratory_rate_bpm !== null)) desired.add(NEN_TAG.healthBreathLog);
  if (flags.some((flag) => flag.flag_type === 'poor_appetite')) desired.add(NEN_TAG.healthAppetiteCheck);
  if (flags.some((flag) => flag.flag_type === 'abnormal_stool')) desired.add(NEN_TAG.healthStoolCheck);
  const recent30 = logs.filter((log) => (daysSince(log.logged_on, now) ?? 31) <= 30);
  if (recent30.length >= 3) desired.add(NEN_TAG.actionDiaryContinued);
  const byPet = new Map<string, number[]>();
  for (const log of logs) {
    if (log.weight_kg === null) continue;
    const weights = byPet.get(log.pet_id) || [];
    if (weights.length < 2) weights.push(Number(log.weight_kg));
    byPet.set(log.pet_id, weights);
  }
  if ([...byPet.values()].some(([latest, previous]) => previous > 0 && Math.abs(latest - previous) / previous >= 0.1)) {
    desired.add(NEN_TAG.healthWeightCheck);
  }
  return desired;
}

export function derivePhotoTagIds(
  counts: { total: number; pending: number; adopted: number } | null | undefined,
): Set<string> {
  const desired = new Set<string>();
  if (Number(counts?.total || 0) > 0) desired.add(NEN_TAG.actionPhotoPosted);
  if (Number(counts?.pending || 0) > 0) desired.add(NEN_TAG.actionPhotoReview);
  if (Number(counts?.adopted || 0) > 0) desired.add(NEN_TAG.actionPhotoApproved);
  return desired;
}
