import { normalizeAllergen, sameAllergen, classifyAllergy, allergenIdentity, allergenOverlap, canonicalAllergyOptions, allergyTextLength, ALLERGY_TEXT_MAX } from './allergy-state.js';
export type RestaurantReservationAllergy =
  | { kind: 'option'; value: string }
  | { kind: 'other'; value: string };

/** 「そのほか」に書ける長さ。整えた後の文字（絵文字なども1文字）で数える。 */
export const RESTAURANT_RESERVATION_OTHER_MAX = ALLERGY_TEXT_MAX;
/**
 * 「そのほか」に書いた文字の直す所。画面とサーバーで同じ関数・同じ数え方（表記を整えた後の文字）にする。
 * 空（「その他：」だけも含む）・100文字超・読み取れない（文字も数字も無い）時に、お客さま向けの1文を返す。問題が無ければ null。
 * 「なし」の言い方はここでは断らない（整える時に「なし」になり、ほかと一緒なら排他で断る）。
 */
export function restaurantReservationOtherProblem(value: string, max: number = RESTAURANT_RESERVATION_OTHER_MAX): string | null {
  const clean = normalizeAllergen(value);
  if (!clean) return 'そのほかのアレルギーを書いてください';
  if (allergyTextLength(value) > max) return `そのほかのアレルギーは${max}文字以内で書いてください`;
  if (!/[\p{L}\p{N}]/u.test(clean)) return 'そのほかのアレルギーは文字で書いてください';
  return null;
}

/** 入力の形だけを確かめる（候補の今の値は読まない）。確定済みかどうかより先に見る。 */
export function restaurantReservationAllergyShapeOk(raw: unknown): boolean {
  return Array.isArray(raw) && raw.length <= 32 && raw.every(item => !!item && typeof item === 'object' && !Array.isArray(item)
    && ((item as Record<string, unknown>).kind === 'option' || (item as Record<string, unknown>).kind === 'other')
    && typeof (item as Record<string, unknown>).value === 'string');
}

/**
 * 前の画面が送る文字（allergyNote）を、選択式と同じ形に整える。区切らない（意味を推測しない）。
 * 決めた「なし」の言い方に完全に一致した時だけ「なし」、それ以外は1つの「そのほか」。空は未回答。
 */
export function restaurantReservationAllergiesFromNote(note: string | null | undefined): RestaurantReservationAllergy[] {
  const text = note?.trim();
  if (!text) return [];
  return normalizeAllergen(text) === 'なし' ? [{ kind: 'option', value: 'なし' }] : [{ kind: 'other', value: text }];
}

/** 断った理由。理由ごとに code を分け、候補の変更と書き方の直しを取り違えて案内しない。 */
export type RestaurantReservationAllergyRejection =
  | { ok: false; reason: 'invalid'; message: string }
  | { ok: false; reason: 'option_unavailable'; message: string }
  | { ok: false; reason: 'other_text'; message: string }
  | { ok: false; reason: 'none_with_others'; message: string };
export const RESTAURANT_RESERVATION_ALLERGY_CODES = {
  invalid: 'invalid_customer_details',
  option_unavailable: 'allergy_option_unavailable',
  other_text: 'invalid_allergy_text',
  none_with_others: 'allergy_none_with_others',
} as const;
const NONE_WITH_OTHERS = '「アレルギーなし」とほかのアレルギーは一緒に選べません';

/**
 * 予約のアレルギーを整えて確かめる（お客さまの確定・仮押さえ・管理画面の手入力・電話・ウォークイン・詳細の編集・前の画面の文字の全部が通る）。
 * 1つずつ「候補・なし・そのほか・読み取れない」に整える。「なし」の言い方（無し・特になし など）は種別に関係なく「なし」。
 * 同じ品目（整えた後の文字が同じ）は先の1件だけ残す。「なし」はほかと一緒に選べない。
 */
export function validateRestaurantReservationAllergies(raw: unknown, options: readonly string[], legacyOther?: string, existingOthers: readonly string[] = [], limits: { otherMax?: number } = {}):
  { ok: true; values: RestaurantReservationAllergy[] } | RestaurantReservationAllergyRejection {
  const invalid = { ok: false as const, reason: 'invalid' as const, message: 'アレルギーを確認してください' };
  if (!Array.isArray(raw) || raw.length > 32) return invalid;
  const values: RestaurantReservationAllergy[] = [];
  const optionKeys = options.map(option => normalizeAllergen(option));
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return invalid;
    const { kind, value } = item as Record<string, unknown>;
    if ((kind !== 'option' && kind !== 'other') || typeof value !== 'string') return invalid;
    const clean = normalizeAllergen(value, options);
    if (clean === 'なし') {
      // 「なし」の言い方は、候補で選んでも自由に書いても同じ「なし」。
    } else if (kind === 'other') {
      const keptLegacy = !!clean && (clean === legacyOther || existingOthers.includes(clean));
      const problem = keptLegacy ? null : restaurantReservationOtherProblem(value, limits.otherMax);
      if (problem) return { ok: false, reason: 'other_text', message: problem };
    } else if (!clean) return invalid;
    else if (!optionKeys.includes(clean)) return { ok: false, reason: 'option_unavailable', message: 'お店のアレルギーの選択肢が変わりました' };
    // 同じ答え（種類→整えた後の文字の順に比べる）は先の1件だけ残す。「なし」と品目は別の物なので残り、下の排他で断る。
    if (values.some(existing => sameAllergen(existing.value, clean))) continue;
    values.push(clean === 'なし' ? { kind: 'option', value: 'なし' } : { kind, value: clean });
  }
  if (values.some(isNone) && values.length > 1) return { ok: false, reason: 'none_with_others', message: NONE_WITH_OTHERS };
  return { ok: true, values };
}

/** 候補の一覧が要るか（候補として選んだ物が「なし」以外にあるか）。要らない時は候補の設定を読まずに確かめる。 */
export function restaurantReservationAllergiesNeedOptions(raw: unknown): boolean {
  return Array.isArray(raw) && raw.some(item => !!item && typeof item === 'object' && (item as Record<string, unknown>).kind === 'option' && normalizeAllergen(String((item as Record<string, unknown>).value ?? '')) !== 'なし');
}

/**
 * すでに入っている答えに、新しい答えを足す（お店が先に記録した品目を守る）。
 * 新しく「なし」を送ったのに品目が入っている時は、矛盾として止める。お店の「なし」に品目が足された時は品目を残す（安全側）。
 */
export function mergeRestaurantReservationAllergies(existing: readonly RestaurantReservationAllergy[], requested: readonly RestaurantReservationAllergy[]):
  { ok: true; values: RestaurantReservationAllergy[] } | RestaurantReservationAllergyRejection {
  // 同じ答え（種類→整えた後の文字の順に比べる）は、すでに入っている1件を残す。
  const merged = [...existing];
  for (const item of requested) if (!merged.some(current => sameAllergen(current.value, item.value))) merged.push(item);
  const items = merged.filter(item => !isNone(item));
  if (items.length && requested.some(isNone)) return { ok: false, reason: 'none_with_others', message: `お店に「${restaurantReservationAllergyLabels(items).join('、')}」の記録があるため、「アレルギーなし」は選べません` };
  if (merged.length > 32) return { ok: false, reason: 'invalid', message: 'アレルギーは32個まで選べます' };
  // お店の「なし」に品目が足された時は、お店の記録も品目も残す（見せ方・注意は品目ありとして扱う）。
  return { ok: true, values: merged };
}

type AllergyAnswerInput = readonly { value: string }[] | string | null | undefined;
const answerValues = (values: AllergyAnswerInput) =>
  // 文字だけの古い記録（「えび、卵」）は、見せる時の区切りで分けて比べる。
  (typeof values === 'string' ? values.split(/[、,，]/) : (values ?? []).map(item => item.value)).filter(value => !!normalizeAllergen(value));
const includesAllergen = (items: readonly string[], value: string) => items.some(item => sameAllergen(item, value));
/** その答えが items に入っているか。1つの文で書いた答えは、区切った品目が全部入っていれば入っていると見る。 */
export function allergyAnswerCovered(value: string, items: readonly string[]): boolean {
  const pool = [...items, ...items.flatMap(item => answerValues(item))], parts = answerValues(value);
  return includesAllergen(pool, value) || (parts.length > 0 && parts.every(part => includesAllergen(pool, part)));
}
/**
 * お客さまの答えを、品目ごとの今の内容と比べられる形にする。1つの文（「卵、乳」）は、区切った全部が今の品目にある時だけ分ける。
 * 1つでも対応しない自由文（「卵は加熱なら可、乳」）は、意味を推測せず原文のまま残す。
 */
export function customerAllergyAnswerItems(answer: CustomerAllergyAnswer, current: readonly string[]): string[] {
  return (typeof answer === 'string' ? [answer] : answer ?? []).flatMap(value => {
    const parts = answerValues(value), whole = includesAllergen(current, value);
    if (parts.length < 2 || !parts.every(part => includesAllergen(current, part))) return [value];
    return whole ? [...parts, value] : parts;
  });
}
/** 保存済みの答えの見え方。お店の「なし」に品目が足された記録は、見せ方と同じく品目だけ（単独の「なし」はそのまま）。 */
const savedAnswerValues = (values: AllergyAnswerInput) => {
  const all = answerValues(values);
  const items = all.filter(value => normalizeAllergen(value) !== 'なし');
  return items.length ? items : all;
};
/**
 * 今送った答えが、保存済みの答えと同じか（送り直しの比べ）。1つずつ種類→整えた後の文字の順に比べ、どちらにも相手と同じ物がある時だけ同じ。
 * 候補か「そのほか」かの違い・表記ゆれ・並び順は同じと見る。未回答どうしは同じ。
 * 保存済みの側だけ、お店の「なし」と品目が両方入った記録を品目で比べる（初回と同じ送り直しを受付済みとして通す）。
 * 送った側の「なし」と品目の混在は、この関数の前に restaurantReservationAllergiesNoneWithOthers で断る。
 */
export function sameRestaurantReservationAllergyAnswer(requested: AllergyAnswerInput, saved: AllergyAnswerInput): boolean {
  const left = answerValues(requested), right = savedAnswerValues(saved);
  return left.every(x => right.some(y => sameAllergen(x, y))) && right.every(y => left.some(x => sameAllergen(x, y)));
}

/** 送った答えに「なし」と品目が一緒に入っていれば断る（確定済みの予約への送り直しでも同じ）。 */
export function restaurantReservationAllergiesNoneWithOthers(values: readonly { value: string }[]): RestaurantReservationAllergyRejection | null {
  const ids = values.map(item => allergenIdentity(item.value)).filter(id => !!id);
  return ids.some(id => id.kind === 'none') && ids.some(id => id.kind === 'item') ? { ok: false, reason: 'none_with_others', message: NONE_WITH_OTHERS } : null;
}

const isNone = (item: RestaurantReservationAllergy) => normalizeAllergen(item.value) === 'なし';

/** お店・お客さまに見せる書き方。前に「なし」と品目が両方入った記録は、品目だけを見せる（安全側）。 */
export function restaurantReservationAllergyLabels(values: readonly RestaurantReservationAllergy[]): string[] {
  const shown = values.some(item => !isNone(item)) ? values.filter(item => !isNone(item)) : values;
  return shown.map(({ kind, value }) => normalizeAllergen(value) === 'なし' ? 'なし' : kind === 'other' ? `その他：${value}` : value);
}
const allergyKey = (item: RestaurantReservationAllergy) => JSON.stringify([item.kind, item.value]);

/**
 * もう一度選んだ後の形。管理画面とお客さまの画面で同じ決まりにする。
 * 「なし」を新しく選んだら「なし」だけ、ほかを選んだら「なし」を外す。同じ物は1つにする。
 */
export function pickRestaurantReservationAllergies(previous: readonly RestaurantReservationAllergy[], next: readonly RestaurantReservationAllergy[]): RestaurantReservationAllergy[] {
  const addedNone = next.some(isNone) && !previous.some(isNone);
  const picked = addedNone ? [{ kind: 'option' as const, value: 'なし' }] : next.filter(item => !isNone(item) || next.length === 1);
  return [...new Map(picked.map(item => [allergyKey(item), item])).values()];
}

export type RestaurantReservationAllergyAnswer = { state: 'unset' | 'none' | 'present'; text: string | null };
/**
 * お客さまの予約の答えだけを見せる（友だち情報の値で埋めない）。
 * 答えていない時は unset・text は null。「なし」とは見せない。前に文字で入った答えは、そのまま見せる。
 */
export function restaurantReservationAllergyAnswer(booking: { allergies?: readonly RestaurantReservationAllergy[] | null; allergyNote?: string | null }): RestaurantReservationAllergyAnswer {
  if (booking.allergies?.length) {
    const state = classifyAllergy(booking.allergies).state;
    if (state === 'none') return { state, text: 'なし' };
    if (state === 'present') return { state, text: restaurantReservationAllergyLabels(booking.allergies.filter(item => !isNone(item))).join('、') };
  }
  const note = booking.allergyNote?.trim();
  if (!note) return { state: 'unset', text: null };
  const state = classifyAllergy(note).state;
  return { state: state === 'unset' ? 'present' : state, text: state === 'none' ? 'なし' : note };
}

export type FriendAllergyReadStatus = 'ready' | 'unreadable';
export type AllergyNoticeSourceKind = 'reservation' | 'store' | 'friend' | 'snapshot';
export interface AllergyNoticeSource {
  source: AllergyNoticeSourceKind;
  shortLabel: '予約' | 'お店' | '友だち' | '控え';
  longLabel: '予約で答えた' | 'お店で足した' | 'お店で直した' | '友だち情報' | '予約時の控え';
  values: string[];
  text: string;
}
export type RestaurantReservationAllergyNoticeKind =
  | 'danger'
  | 'friend_caution'
  | 'unreadable'
  | 'none'
  | 'unset';

/** 品目ごとの答え。選ぶ形になる前の予約だけ、1つの文で残る。 */
export type CustomerAllergyAnswer = readonly string[] | string | null;

export interface RestaurantReservationAllergyNoticeInput {
  allergies?: readonly RestaurantReservationAllergy[] | null;
  allergyNote?: string | null;
  /** お店が書き換える前の、お客さまの答え。undefined は書き換えの記録なし、null は「未回答だった」。 */
  customerAnswer?: CustomerAllergyAnswer;
  /** お客さまの答えとお店の変更を分けられない。出どころの印を付けず、今の内容だけを出す。 */
  customerAnswerUnknown?: boolean;
  friendAllergy?: unknown;
  friendAllergyStatus?: FriendAllergyReadStatus | null;
  snapshotAllergy?: unknown;
  courseAllergens?: unknown;
  courseName?: string | null;
}

export interface RestaurantReservationAllergyNotice {
  kind: RestaurantReservationAllergyNoticeKind;
  reservationState: 'unset' | 'none' | 'present';
  friendState: 'empty' | 'none' | 'present' | 'unreadable';
  snapshotState: 'empty' | 'none' | 'present';
  reservationValues: string[];
  friendValues: string[];
  snapshotValues: string[];
  combinedValues: string[];
  boardValues: string[];
  courseOverlap: string[];
  hasCourseOverlap: boolean;
  needsTodayNotice: boolean;
  sources: AllergyNoticeSource[];
  /** お客さまの答えの後に、お店が食事の情報を変えている。 */
  storeEdited: boolean;
  friendCautionText: string | null;
  unreadableText: string | null;
  courseOverlapText: string | null;
}

const FRIEND_UNREADABLE_TEXT = '友だち情報を確認できません';

/** 予約時の控え（dining_snapshot_json）からアレルギーの値を取り出す。複数品目の配列があればそちらを使う。 */
export function snapshotAllergyOf(
  dining: { allergy?: string | null; allergyValues?: readonly string[] | null } | null | undefined,
): readonly string[] | string | null {
  if (!dining) return null;
  return dining.allergyValues?.length ? dining.allergyValues : dining.allergy ?? null;
}

/** お客さまの答えの控え。何も無ければ「お店の変更の記録なし」で、今の内容がそのままお客さまの答え。 */
export type ReservationAllergyOrigin = { customerAnswer?: CustomerAllergyAnswer; customerAnswerUnknown?: true };

const sameAnswer = (left: unknown, right: unknown): boolean => {
  const a = classifyAllergy(left), b = classifyAllergy(right);
  return a.state === b.state && a.values.length === b.values.length && a.values.every((value) => b.values.some((other) => sameAllergen(value, other)));
};

/**
 * 保存済みの控え（dining_snapshot_json の中身）から、お客さまの答えを決める。
 * customerAnswer を残す前の控えは、確実に言える時だけ最初の値（original）から戻し、言えない時は unknown にする。
 * - 最初の値は、予約の答えが無いと LINE の友だち情報で埋まる（友だち情報は配列の文字で入る）。
 * - LINE の予約は、最初の値と今の値の差がお客さまの確定か、お店の変更かを見分けられない。
 * - 控えと今の値が違う予約は、予約サイトからの取り込みなど、控えを通らない変更が入っている。
 */
export function reservationAllergyOrigin(
  saved: Record<string, unknown> | null | undefined,
  row: { allergy_note?: unknown; line_uid?: unknown },
): ReservationAllergyOrigin {
  if (!saved || Object.keys(saved).length === 0) return {};
  if (saved.customerAnswerUnknown === true) return { customerAnswerUnknown: true };
  const note = typeof row.allergy_note === 'string' ? row.allergy_note : null;
  const untracked = !sameAnswer(saved.allergy, note);
  if ('customerAnswer' in saved) return untracked ? { customerAnswerUnknown: true } : { customerAnswer: saved.customerAnswer as CustomerAllergyAnswer };
  const first = (saved.original && typeof saved.original === 'object' ? saved.original : saved) as Record<string, unknown>;
  if (!('allergy' in first)) return { customerAnswerUnknown: true };
  // 誰の LINE か分からない時も、友だち情報で埋まった見込みがある側に倒す。
  const linked = row.line_uid === undefined || (typeof row.line_uid === 'string' && row.line_uid.trim() !== '');
  const fromFriend = linked && typeof first.allergy === 'string' && first.allergy.trim().startsWith('[');
  if (fromFriend) return classifyAllergy(note).state === 'unset' && !untrackedClear(saved) ? {} : { customerAnswerUnknown: true };
  if (sameAnswer(first.allergy, note)) return {};
  return linked || untracked ? { customerAnswerUnknown: true } : { customerAnswer: first.allergy as string | null };
}

/** 友だち情報で埋まった予約に答えが入り、その後に消された（控えの今の値だけが空）。 */
const untrackedClear = (saved: Record<string, unknown>): boolean => !!saved.original && classifyAllergy(saved.allergy).state === 'unset';

/**
 * 予約の食事情報の出どころ。お店が後から変えた時だけ、お客さまの答えとお店の変更を分ける。
 * 足しただけなら足した品目を「お店で足した」、答えを外した・置き換えた時は今の内容を「お店で直した」で出す。
 */
function reservationAllergySources(
  current: { state: 'unset' | 'none' | 'present'; values: string[] },
  customerAnswer: CustomerAllergyAnswer | undefined,
  unknown: boolean,
): { sources: AllergyNoticeSource[]; storeEdited: boolean } {
  if (unknown) return { sources: [], storeEdited: false };
  const textOf = (answer: typeof current) =>
    answer.state === 'present' ? answer.values.join('・') : answer.state === 'none' ? 'なし' : '未回答';
  const answered = (answer: typeof current): AllergyNoticeSource => ({
    source: 'reservation',
    shortLabel: '予約',
    longLabel: '予約で答えた',
    values: answer.values,
    text: textOf(answer),
  });
  const original = customerAnswer === undefined ? null : classifyAllergy(customerAnswer);
  const removed = original?.values.filter((value) => !current.values.some((now) => sameAllergen(now, value))) ?? [];
  const added = original ? current.values.filter((value) => !original.values.some((was) => sameAllergen(was, value))) : [];
  if (!original || (original.state === current.state && removed.length === 0 && added.length === 0)) {
    return { sources: current.state === 'unset' ? [] : [answered(current)], storeEdited: false };
  }
  const onlyAdded = added.length > 0 && removed.length === 0 && original.state !== 'none';
  const values = onlyAdded ? added : current.values;
  return {
    sources: [
      answered(original),
      {
        source: 'store',
        shortLabel: 'お店',
        longLabel: onlyAdded ? 'お店で足した' : 'お店で直した',
        values,
        text: onlyAdded ? values.join('・') : textOf(current),
      },
    ],
    storeEdited: true,
  };
}

/**
 * お店の3画面（今日の予約の右の段・予約台帳の一覧・予約の詳細の窓）と時間の盤で使うアレルギー注意の共通判定。
 * 注意の対象は「予約の答え ∪ 今の友だち情報」とし、予約が未回答で今の友だち情報が空または読めない時に控えに品目があれば控えも注意に出す。
 * コースとの重なりも出した品目で照合する。予約が「なし」で友だち情報に品目がある時は予約の「なし」を残したまま琥珀の一文を返す。
 * 友だち情報を読めなかった時は「未回答」や「なし」へ倒さず、読めないことが分かる文を返す。
 */
export function resolveRestaurantReservationAllergyNotice(
  input: RestaurantReservationAllergyNoticeInput,
): RestaurantReservationAllergyNotice {
  const reservation = classifyAllergy(input.allergies?.length ? input.allergies : input.allergyNote);
  const { sources: reservationSources, storeEdited } = reservationAllergySources(
    reservation,
    // 前に1つの文で入った答えは、品目ごとの今の答えと全部対応する時だけ区切りで分ける。
    input.customerAnswer && input.allergies?.length ? customerAllergyAnswerItems(input.customerAnswer, input.allergies.map(item => item.value)) : input.customerAnswer,
    input.customerAnswerUnknown === true,
  );
  const friendUnreadable = input.friendAllergyStatus === 'unreadable';
  const classifiedFriend = friendUnreadable ? { state: 'unset' as const, values: [] as string[] } : classifyAllergy(input.friendAllergy);
  const friendState: RestaurantReservationAllergyNotice['friendState'] = friendUnreadable
    ? 'unreadable'
    : classifiedFriend.state === 'unset'
      ? 'empty'
      : classifiedFriend.state;
  const classifiedSnapshot = classifyAllergy(input.snapshotAllergy);
  const snapshotState: RestaurantReservationAllergyNotice['snapshotState'] =
    classifiedSnapshot.state === 'unset' ? 'empty' : classifiedSnapshot.state;
  const useSnapshot =
    reservation.state === 'unset'
    && (friendState === 'empty' || friendState === 'unreadable')
    && snapshotState === 'present';
  const activeSnapshotValues = useSnapshot ? classifiedSnapshot.values : [];

  const combinedValues = canonicalAllergyOptions([
    ...reservation.values,
    ...classifiedFriend.values,
    ...activeSnapshotValues,
  ]);
  const courseOverlap = allergenOverlap(combinedValues, input.courseAllergens);
  const hasCourseOverlap = courseOverlap.length > 0;
  const cleanCourse = input.courseName?.trim() ?? '';
  const courseSuffix = cleanCourse && cleanCourse !== '席のみ' ? `（${cleanCourse}）` : '';
  const courseOverlapText = hasCourseOverlap ? `コースと重なり：${courseOverlap.join('・')}${courseSuffix}` : null;
  const unreadableText = friendUnreadable ? FRIEND_UNREADABLE_TEXT : null;

  if (reservation.state === 'present' || (reservation.state === 'unset' && friendState === 'present') || useSnapshot) {
    const sources: AllergyNoticeSource[] = [...reservationSources];
    if (friendState === 'present') {
      sources.push({
        source: 'friend',
        shortLabel: '友だち',
        longLabel: '友だち情報',
        values: classifiedFriend.values,
        text: classifiedFriend.values.join('・'),
      });
    }
    if (useSnapshot) {
      sources.push({
        source: 'snapshot',
        shortLabel: '控え',
        longLabel: '予約時の控え',
        values: classifiedSnapshot.values,
        text: classifiedSnapshot.values.join('・'),
      });
    }
    return {
      kind: 'danger',
      reservationState: reservation.state,
      friendState,
      snapshotState,
      reservationValues: reservation.values,
      friendValues: classifiedFriend.values,
      snapshotValues: classifiedSnapshot.values,
      combinedValues,
      boardValues: combinedValues,
      courseOverlap,
      hasCourseOverlap,
      needsTodayNotice: true,
      sources,
      storeEdited,
      friendCautionText: null,
      unreadableText,
      courseOverlapText,
    };
  }

  if (reservation.state === 'none' && friendState === 'present') {
    return {
      kind: 'friend_caution',
      reservationState: 'none',
      friendState: 'present',
      snapshotState,
      reservationValues: [],
      friendValues: classifiedFriend.values,
      snapshotValues: classifiedSnapshot.values,
      combinedValues,
      boardValues: combinedValues,
      courseOverlap,
      hasCourseOverlap,
      needsTodayNotice: true,
      sources: reservationSources,
      storeEdited,
      friendCautionText: `友だち情報には ${classifiedFriend.values.join('・')} の登録があります`,
      unreadableText: null,
      courseOverlapText,
    };
  }

  if (friendState === 'unreadable') {
    return {
      kind: 'unreadable',
      reservationState: reservation.state,
      friendState: 'unreadable',
      snapshotState,
      reservationValues: [],
      friendValues: [],
      snapshotValues: classifiedSnapshot.values,
      combinedValues: [],
      boardValues: [],
      courseOverlap: [],
      hasCourseOverlap: false,
      needsTodayNotice: true,
      sources: reservationSources,
      storeEdited,
      friendCautionText: null,
      unreadableText: FRIEND_UNREADABLE_TEXT,
      courseOverlapText: null,
    };
  }

  if (reservation.state === 'none' || friendState === 'none') {
    const fromReservation = reservation.state === 'none';
    return {
      kind: 'none',
      reservationState: reservation.state,
      friendState,
      snapshotState,
      reservationValues: [],
      friendValues: [],
      snapshotValues: classifiedSnapshot.values,
      combinedValues: [],
      boardValues: [],
      courseOverlap: [],
      hasCourseOverlap: false,
      needsTodayNotice: false,
      sources: fromReservation
        ? reservationSources
        : [...reservationSources, { source: 'friend', shortLabel: '友だち', longLabel: '友だち情報', values: [], text: 'なし' }],
      storeEdited,
      friendCautionText: null,
      unreadableText: null,
      courseOverlapText: null,
    };
  }

  return {
    kind: 'unset',
    reservationState: 'unset',
    friendState: 'empty',
    snapshotState,
    reservationValues: [],
    friendValues: [],
    snapshotValues: classifiedSnapshot.values,
    combinedValues: [],
    boardValues: [],
    courseOverlap: [],
    hasCourseOverlap: false,
    needsTodayNotice: false,
    sources: reservationSources,
    storeEdited,
    friendCautionText: null,
    unreadableText: null,
    courseOverlapText: null,
  };
}
