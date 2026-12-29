import { ALCOHOL_CATEGORY, DELIVERY_FEE_MODES, deliveryFreeOverFloor, deliveryPriceFloor, type DeliveryFeeMode, type DeliveryPriceRule } from '@line-crm/shared';
import { connectedGoogleProfile } from '../../services/restaurant-google-hours-source.js';
import { tokyoDateText } from '../../services/restaurant-delivery.js';
import { connectionRow, type LineDeliveryStore } from './connection.js';
import { paymentReadiness } from './payments.js';

interface SettingsRow {
  accepting: number; auto_accept: number; hours_mode: 'business' | 'custom'; opens_at: string; closes_at: string; prep_minutes: number; cost_limit: number;
  fee_mode: DeliveryFeeMode; fee: number; free_over: number; keep_percent: number; intake_status: 'open' | 'busy' | 'paused'; intake_minutes: number; intake_until: string | null; version: number;
}
interface StoredOption { id: string; name: string; price: number; soldOutOn: string | null }
interface MenuRow { id: string; name: string; category: string | null; price: number; line_price: number | null; shown: number | null; sold_out_on: string | null; options_json: string | null }
export interface MenuOption { id: string; name: string; price: number; soldOut: boolean }
export interface MenuState { id: string; name: string; category: string | null; price: number; linePrice: number; alcohol: boolean; shown: boolean; soldOut: boolean; options: MenuOption[] }

/** まだ保存していないお店の初めの値。DB の初めの値と同じ。 */
const FIRST: SettingsRow = {
  accepting: 0, auto_accept: 0, hours_mode: 'business', opens_at: '11:00', closes_at: '21:00', prep_minutes: 20, cost_limit: 900,
  fee_mode: 'fixed', fee: 500, free_over: 0, keep_percent: 80, intake_status: 'open', intake_minutes: 0, intake_until: null, version: 0,
};
const DAY_MS = 86_400_000;
const JST_MS = 9 * 3_600_000;
/** 日本の日付。売り切れは、この日付が変わると自動で戻る。 */
const jstDay = (now: number): string => tokyoDateText(Math.floor(now / 1000));

const settingsRow = async (db: D1Database, accountId: string): Promise<SettingsRow> =>
  await db.prepare('SELECT * FROM line_delivery_settings WHERE account_id=?').bind(accountId).first<SettingsRow>() ?? FIRST;
const ruleOf = (row: SettingsRow, ratePercent: number | null): DeliveryPriceRule => ({ feeMode: row.fee_mode, fee: row.fee, costLimit: row.cost_limit, keepPercent: row.keep_percent, ratePercent });

async function readMenus(db: D1Database, store: LineDeliveryStore, rule: DeliveryPriceRule, today: string): Promise<MenuState[]> {
  const { results } = await db.prepare(`SELECT i.id,i.name,i.category,i.price,m.line_price,m.shown,m.sold_out_on,m.options_json FROM rt_menu_items i
    LEFT JOIN line_delivery_menus m ON m.menu_id=i.id WHERE i.store_id=? AND i.kind='a_la_carte' AND i.status='active' ORDER BY i.name,i.id`).bind(store.id).all<MenuRow>();
  return results.map((row) => {
    const alcohol = row.category === ALCOHOL_CATEGORY;
    return {
      id: row.id, name: row.name, category: row.category, price: row.price, linePrice: row.line_price ?? deliveryPriceFloor(row.price, rule),
      alcohol, shown: row.shown === 1 && !alcohol, soldOut: row.sold_out_on === today,
      options: (JSON.parse(row.options_json ?? '[]') as StoredOption[]).map(({ id, name, price, soldOutOn }) => ({ id, name, price, soldOut: soldOutOn === today })),
    };
  });
}

/** お店の住所と電話番号は、Google ビジネスに登録した内容を使う。同じ事を2か所に入れさせない。 */
async function pickupStore(db: D1Database, store: LineDeliveryStore) {
  const profile = await connectedGoogleProfile(db, store.id);
  const place = profile?.address;
  const address = place ? [place.administrativeArea, place.locality, ...place.addressLines].filter(Boolean).join('') : '';
  return { name: store.name, address: address || null, phone: profile?.phone ?? null };
}

export async function readSettings(db: D1Database, store: LineDeliveryStore, now: number) {
  const [row, connection, pickup] = await Promise.all([settingsRow(db, store.lineAccountId), connectionRow(db, store.lineAccountId), pickupStore(db, store)]);
  const ready = paymentReadiness();
  const uberDirect = Boolean(connection?.credentials_encrypted) && connection?.broken === 0;
  return {
    version: row.version, accepting: row.accepting === 1, autoAccept: row.auto_accept === 1, uberDirect, payments: ready.payments, legalNotice: ready.legalNotice, store: pickup,
    hoursMode: row.hours_mode, opensAt: row.opens_at, closesAt: row.closes_at, prepMinutes: row.prep_minutes, costLimit: row.cost_limit, feeMode: row.fee_mode, fee: row.fee, freeOver: row.free_over,
    keepPercent: row.keep_percent, ratePercent: ready.ratePercent, menus: await readMenus(db, store, ruleOf(row, ready.ratePercent), jstDay(now)),
  };
}
export type LineDeliverySettings = Awaited<ReturnType<typeof readSettings>>;

export class SettingsError extends Error {
  constructor(message: string, public status: 400 | 409 = 400) { super(message); }
}
const refuse = (message: string, status?: 400 | 409): never => { throw new SettingsError(message, status); };
const whole = (value: unknown, min: number, max: number, message: string): number => Number.isInteger(value) && (value as number) >= min && (value as number) <= max ? value as number : refuse(message);
const flag = (value: unknown): boolean => typeof value === 'boolean' ? value : refuse('設定の内容が正しくありません');
const time = (value: unknown): string => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value) ? value : refuse('受け付ける時間を確かめてください');

function readOptions(value: unknown, today: string): StoredOption[] {
  if (!Array.isArray(value) || value.length > 20) return refuse('追加できる物は 20 個までです');
  const ids = new Set<string>();
  return value.map((entry: Record<string, unknown>) => {
    const name = typeof entry?.name === 'string' ? entry.name.trim() : '';
    if (!name || name.length > 30) refuse('追加できる物の名前は 30 文字までで入れてください');
    if (typeof entry.id !== 'string' || !/^[-\w]{1,64}$/.test(entry.id) || ids.has(entry.id)) refuse('設定の内容が正しくありません');
    ids.add(entry.id as string);
    return { id: entry.id as string, name, price: whole(entry.price, 0, 100_000, '追加できる物の値段を確かめてください'), soldOutOn: flag(entry.soldOut) ? today : null };
  });
}

/** 画面から来た設定をすべて確かめてから、1回で保存する。名前・店の値段・分類は受け取らず、いまのメニュー管理の内容で計算し直す。 */
export async function saveSettings(db: D1Database, store: LineDeliveryStore, body: Record<string, unknown>, now: number): Promise<void> {
  const version = whole(body.version, 0, Number.MAX_SAFE_INTEGER, '設定を読み直してください');
  const today = jstDay(now);
  const feeMode = (DELIVERY_FEE_MODES as readonly unknown[]).includes(body.feeMode) ? body.feeMode as DeliveryFeeMode : refuse('お客さまの配達料を選んでください');
  const hoursMode = body.hoursMode === 'business' || body.hoursMode === 'custom' ? body.hoursMode : refuse('受け付ける時間を選んでください');
  const opensAt = time(body.opensAt), closesAt = time(body.closesAt);
  if (hoursMode === 'custom' && opensAt === closesAt) refuse('はじまりとおわりを、違う時刻にしてください');
  const accepting = flag(body.accepting), autoAccept = flag(body.autoAccept);
  const prep = whole(body.prepMinutes, 5, 120, '料理の準備は 5〜120分 で入れてください');
  const costLimit = whole(body.costLimit, 300, 10_000, 'お届けする範囲は 300〜10,000円 で入れてください');
  const fee = whole(body.fee, 0, 10_000, 'お客さまの配達料は 0〜10,000円 で入れてください');
  const freeOver = whole(body.freeOver, 0, 1_000_000, '0円になる額を確かめてください');
  const keepPercent = whole(body.keepPercent, 50, 100, '純利益の目標は 50〜100 で入れてください');

  const current = await readSettings(db, store, now);
  if (current.version !== version) refuse('ほかの人が先に設定を変えました。画面を読み直してください', 409);
  const rule: DeliveryPriceRule = { feeMode, fee, costLimit, keepPercent, ratePercent: current.ratePercent };
  const sent = new Map((Array.isArray(body.menus) ? body.menus as Array<Record<string, unknown>> : refuse('設定の内容が正しくありません')).map((menu) => [menu?.id, menu]));
  // 画面を開いた後に増えた・消えたメニューは、送られた分だけを保存する。ほかの店の番号は、ここに出てこないので無視される。
  const menus = current.menus.filter((menu) => sent.has(menu.id)).map((menu) => {
    const change = sent.get(menu.id)!;
    const shown = flag(change.shown);
    if (menu.alcohol && shown) refuse('お酒は、デリバリーに出せません');
    const linePrice = whole(change.linePrice, 0, 1_000_000, `${menu.name}の値段を確かめてください`);
    if (shown && linePrice < deliveryPriceFloor(menu.price, rule)) refuse(`${menu.name}は、${deliveryPriceFloor(menu.price, rule).toLocaleString('ja-JP')}円からにしてください`);
    return { id: menu.id, price: menu.price, alcohol: menu.alcohol, shown, linePrice, soldOutOn: flag(change.soldOut) ? today : null, options: readOptions(change.options, today) };
  });
  if (feeMode === 'free_over') {
    const from = deliveryFreeOverFloor(menus, rule);
    if (freeOver < from) refuse(`0円になる額は ${from.toLocaleString('ja-JP')}円からにしてください`);
  }
  if (accepting && !(current.uberDirect && current.payments && current.legalNotice && current.ratePercent !== null && current.store.address && current.store.phone && menus.some((menu) => menu.shown))) {
    refuse('受け付けを始めるために、足りないものがあります。「受け付けを始めるには」を確かめてください', 409);
  }

  const at = new Date(now).toISOString();
  const values = [store.id, accepting ? 1 : 0, autoAccept ? 1 : 0, hoursMode, opensAt, closesAt, prep, costLimit, feeMode, fee, freeOver, keepPercent, at];
  const mine = 'EXISTS(SELECT 1 FROM line_delivery_settings WHERE account_id=? AND version=? AND updated_at=?)';
  const [saved] = await db.batch([
    db.prepare(`INSERT INTO line_delivery_settings(store_id,accepting,auto_accept,hours_mode,opens_at,closes_at,prep_minutes,cost_limit,fee_mode,fee,free_over,keep_percent,updated_at,account_id,version) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,1)
      ON CONFLICT(account_id) DO UPDATE SET store_id=excluded.store_id,accepting=excluded.accepting,auto_accept=excluded.auto_accept,hours_mode=excluded.hours_mode,opens_at=excluded.opens_at,closes_at=excluded.closes_at,prep_minutes=excluded.prep_minutes,
        cost_limit=excluded.cost_limit,fee_mode=excluded.fee_mode,fee=excluded.fee,free_over=excluded.free_over,keep_percent=excluded.keep_percent,updated_at=excluded.updated_at,version=version+1 WHERE line_delivery_settings.version=?`).bind(...values, store.lineAccountId, version),
    // 上の保存が通った時だけ、料理の分も書く。
    db.prepare(`INSERT INTO line_delivery_menus(menu_id,account_id,line_price,shown,sold_out_on,options_json)
      SELECT json_extract(value,'$.id'),?,json_extract(value,'$.linePrice'),json_extract(value,'$.shown'),json_extract(value,'$.soldOutOn'),json_extract(value,'$.options') FROM json_each(?) WHERE ${mine}
      ON CONFLICT(menu_id) DO UPDATE SET account_id=excluded.account_id,line_price=excluded.line_price,shown=excluded.shown,sold_out_on=excluded.sold_out_on,options_json=excluded.options_json`)
      .bind(store.lineAccountId, JSON.stringify(menus.map((menu) => ({ id: menu.id, linePrice: menu.linePrice, shown: menu.shown ? 1 : 0, soldOutOn: menu.soldOutOn, options: JSON.stringify(menu.options) }))), store.lineAccountId, version + 1, at),
  ]);
  if (saved!.meta.changes !== 1) refuse('ほかの人が先に設定を変えました。画面を読み直してください', 409);
}

export interface LineIntake { status: 'open' | 'busy' | 'paused'; minutes: number; until: string | null }
/** 期限を過ぎた混雑中・お休み中は、受け付け中として返す。「あすまで」は時刻を出さない（until は null）。 */
export function intakeOf(row: Pick<SettingsRow, 'intake_status' | 'intake_minutes' | 'intake_until'>, now: number): LineIntake {
  if (row.intake_status === 'open' || !row.intake_until || Date.parse(row.intake_until) <= now) return { status: 'open', minutes: 0, until: null };
  return { status: row.intake_status, minutes: row.intake_status === 'busy' ? row.intake_minutes : 0, until: row.intake_status === 'paused' && row.intake_minutes === 0 ? null : row.intake_until };
}
/** 「LINE で注文を受ける」がオフの間は null。受けていないのに「受け付け中」と出さない。 */
export async function readIntake(db: D1Database, accountId: string, now: number): Promise<LineIntake | null> {
  const row = await settingsRow(db, accountId);
  return row.accepting ? intakeOf(row, now) : null;
}

/** 混雑中は1時間、準備の時間に minutes を足す。お休み中は minutes の間、null ならあすの0時まで。 */
export async function changeIntake(db: D1Database, store: LineDeliveryStore, body: Record<string, unknown>, now: number): Promise<LineIntake> {
  const { status, minutes } = body;
  const paused = status === 'paused', busy = status === 'busy';
  if (!(status === 'open' || (busy && [10, 20, 30].includes(minutes as number)) || (paused && (minutes === null || [15, 30, 60].includes(minutes as number))))) refuse('受け付けの状態を選んでください');
  const until = status === 'open' ? null
    : busy ? now + 3_600_000
      : minutes === null ? Date.parse(`${jstDay(now)}T00:00:00Z`) - JST_MS + DAY_MS : now + (minutes as number) * 60_000;
  const at = new Date(now).toISOString();
  const row = { intake_status: status as SettingsRow['intake_status'], intake_minutes: status === 'open' ? 0 : Number(minutes ?? 0), intake_until: until === null ? null : new Date(until).toISOString() };
  // 設定の画面の版は進めない。受け付けを変えただけで、書きかけの設定を保存できなくしない。
  await db.prepare(`INSERT INTO line_delivery_settings(account_id,store_id,intake_status,intake_minutes,intake_until,version,updated_at) VALUES(?,?,?,?,?,0,?)
    ON CONFLICT(account_id) DO UPDATE SET intake_status=excluded.intake_status,intake_minutes=excluded.intake_minutes,intake_until=excluded.intake_until`)
    .bind(store.lineAccountId, store.id, row.intake_status, row.intake_minutes, row.intake_until, at).run();
  return intakeOf(row, now);
}
