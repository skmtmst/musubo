/**
 * はじめにやることの「事前確認」。店ごとに、使うものを4つ聞いて覚える。
 * 答えは、はじめにやることの手順と選択肢にだけ使う（左メニューや機能のオン・オフは変えない）。
 */
export const SETUP_PRECHECK_KEYS = ['coupons', 'visitStamps', 'bookingSites', 'googleBusiness'] as const;
export type SetupPrecheckKey = (typeof SETUP_PRECHECK_KEYS)[number];
export type SetupPrecheckAnswers = Record<SetupPrecheckKey, boolean>;

/** 質問の文と、2つの選択肢（はい側・いいえ側）の言葉。 */
export const SETUP_PRECHECK_QUESTIONS: ReadonlyArray<{ key: SetupPrecheckKey; title: string; short: string; yes: string; no: string }> = [
  { key: 'coupons', title: 'クーポンを使いますか？', short: 'クーポン', yes: '使う', no: '使わない' },
  { key: 'visitStamps', title: '来店ポイント（来店スタンプ）を使いますか？', short: '来店ポイント（来店スタンプ）', yes: '使う', no: '使わない' },
  { key: 'bookingSites', title: 'グルメサイト・予約サイトとつなぎますか？', short: 'グルメサイト・予約サイト', yes: 'つなぐ', no: 'つながない' },
  { key: 'googleBusiness', title: 'Googleビジネスとつなぎますか？', short: 'Googleビジネス', yes: 'つなぐ', no: 'つながない' },
];

/** 4つすべてに、はい・いいえのどちらかで答えているときだけ受け取る。 */
export function readSetupPrecheck(input: unknown): SetupPrecheckAnswers | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const source = input as Record<string, unknown>;
  if (Object.keys(source).some(key => !(SETUP_PRECHECK_KEYS as readonly string[]).includes(key))) return null;
  if (SETUP_PRECHECK_KEYS.some(key => typeof source[key] !== 'boolean')) return null;
  return Object.fromEntries(SETUP_PRECHECK_KEYS.map(key => [key, source[key]])) as SetupPrecheckAnswers;
}

/** ホテルのチェックイン・チェックアウトの時刻（店の時間帯。15分きざみ。チェックアウトは翌日）。 */
const isTime = (value: unknown): value is string => typeof value === 'string' && /^([01]\d|2[0-3]):(00|15|30|45)$/.test(value);
export function readHotelStayTimes(input: unknown): { checkIn: string; checkOut: string } | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const { checkIn, checkOut } = input as Record<string, unknown>;
  return isTime(checkIn) && isTime(checkOut) ? { checkIn, checkOut } : null;
}
