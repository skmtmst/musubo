import {countInterpolationTemplateCharacters,maskInterpolationTextPropertiesForValidation} from './interpolation-template-length.js';
import { couponPresentation, couponPresentationError, isCouponType, couponViewUrl, hasCouponPresentation, type CouponPresentationInput } from './coupon-presentation.js';
import { researchFormLayout } from './research-form.js';
import { validateTapExtrasTree, type TapExtras } from './tap-extras.js';
import { validateFlexMessage } from './line-message-limits.js';
/**
 * 配信用素材 → LINE の正規形。
 *
 * カルーセル・リッチメッセージ・クーポン・リサーチは、画面だけで作った
 * 独自の形で、LINE にそのまま渡せる種別が無い。別々に書いていたときは、
 * 画面では通るのに送信で「未対応」で断られるか、中身の JSON がそのまま
 * 相手のトークに届いていた。
 *
 * **画面の保存（1吹き出し）と Worker の複数吹き出し解析が同じ関数を使う。**
 * 片方だけ直すと必ずまたずれるので、変換と検証はここに1つだけ置く。
 */

export type BroadcastAssetKind = 'rich_message' | 'card_message' | 'coupon' | 'research';

export interface AssetCardInput {
  tapExtras?: TapExtras;
  imageUrl?: unknown;
  title?: unknown;
  description?: unknown;
  actionLabel?: unknown;
  actionUrl?: unknown;
  actionType?: unknown;
  actionText?: unknown;
}

export interface AssetPayloadInput extends CouponPresentationInput {
  cards?: unknown;
  moreCard?: unknown;
  tapExtras?: TapExtras;
  imageUrl?: unknown;
  description?: unknown;
  actionUrl?: unknown;
  baseUrl?: unknown;
  baseSize?: unknown;
  tapAreas?: unknown;
  coordinateUnit?: unknown;
  assetId?: unknown;
  assetVersion?: unknown;
  startsAt?: unknown;
  endsAt?: unknown;
  oncePerFriend?: unknown;
  maxUsesPerFriend?: unknown;
  instructions?: unknown;
  title?: unknown;
  lottery?: unknown;
  questions?: unknown;
  answerActions?: unknown;
  imageMediaId?: unknown;
  imageMediaKind?: unknown;
  imagemapImages?: unknown;
  visibility?: unknown;
  /** クーポン：配らなくても、友だち全員のクーポン画面に出す。 */
  openToAll?: unknown;
  lotteryRate?: unknown;
  winnerLimit?: unknown;
  useActions?: unknown;
  targetTagId?: unknown;
  showProgress?: unknown;
  showResult?: unknown;
}

export interface ConvertedAssetMessage {
  messageType: 'carousel' | 'flex' | 'text' | 'imagemap';
  messageContent: string;
  altText: string;
}

export type AssetConversion =
  | { ok: true; message: ConvertedAssetMessage }
  | { ok: false; error: string };

/** カルーセルのパネル上限（LINE の template carousel は10列まで）。 */
export const ASSET_MAX_PANELS = 10;

const KIND_LABEL: Record<BroadcastAssetKind, string> = {
  rich_message: 'リッチメッセージ',
  card_message: 'カルーセル',
  coupon: 'クーポン',
  research: 'リサーチ',
};

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function httpsUrl(value: string): boolean {
  if (!value) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && Boolean(url.hostname);
  } catch {
    return false;
  }
}

/**
 * 保存時の形の検査。配信できるかではなく、作りかけとして保てるかを見る。
 *
 * 枚数と必須項目だけを見て、リンク先の有無は見ない。リンク先が無くても
 * 保存はできるが、そのままでは配信できないことは変換（convertBroadcastAsset）
 * が保存・送信の直前で具体的に指摘する。
 */
export function validateAssetPayload(kind: BroadcastAssetKind, payload: AssetPayloadInput, options:{template?:boolean; couponDraft?:boolean}={}): string | null {
  const extrasError = validateTapExtrasTree(payload);
  if (extrasError) return extrasError;
  if (kind === 'card_message') {
    const cards = Array.isArray(payload.cards) ? payload.cards : [];
    if (cards.length < 1 || cards.length > ASSET_MAX_PANELS) {
      return `パネルは1〜${ASSET_MAX_PANELS}枚で設定してください（いまは${cards.length}枚）`;
    }
    if (payload.moreCard === true && cards.length > ASSET_MAX_PANELS - 1) {
      return `「もっと見る」パネルを付けるときは${ASSET_MAX_PANELS - 1}枚までです。パネルを減らすか、「もっと見る」を外してください`;
    }
    for (let index = 0; index < cards.length; index++) {
      const card = (cards[index] ?? {}) as AssetCardInput;
      if (!text(card.title)) return `パネル${index + 1}にタイトルを入力してください`;
    }
    return null;
  }
  if (kind === 'rich_message') {
    if (!text(payload.imageUrl)) return '画像を設定してください';
    if (payload.tapAreas !== undefined) return richMessageActions(payload, Number((payload.baseSize as { height?: number } | undefined)?.height ?? 1040),options.template).error ?? null;
    return null;
  }
  if (kind === 'coupon') return options.couponDraft ? couponDraftPayloadError(payload) : couponPayloadError(payload);
  if (payload.questions !== undefined) {
    if(!Array.isArray(payload.questions) || payload.questions.length<1 || payload.questions.length>10) return '質問は1〜10問で設定してください';
    for(const item of payload.questions) {
      if(!item || typeof item!=='object') return '質問の内容を確認してください';
      const q=item as Record<string,unknown>;
      if(!text(q.text) || !['single','multiple','free'].includes(String(q.format)) || typeof q.required!=='boolean') return '質問文・答え方・必須の指定を確認してください';
      if(q.choiceTapExtras !== undefined && (!Array.isArray(q.choiceTapExtras) || q.choiceTapExtras.length !== (q.format === 'free' ? 0 : Array.isArray(q.choices) ? q.choices.length : 0))) return '選択肢ごとの追加処理を確認してください';
      if(q.format!=='free' && (!Array.isArray(q.choices) || q.choices.length<1 || q.choices.length>13 || q.choices.some(choice=>!text(choice)))) return '選択肢は1〜13件で設定してください';
    }
    try { researchFormLayout('validation', 1, 'リサーチ', payload as Record<string, unknown>); } catch (error) { return error instanceof Error ? error.message : '質問を確認してください'; }
    return null;
  }
  if (!text(payload.description) && !text(payload.actionUrl)) {
    return `${KIND_LABEL[kind]}の内容またはリンク先を入力してください`;
  }
  return null;
}

interface CarouselColumn {
  thumbnailImageUrl?: string;
  title?: string;
  text: string;
  actions: Array<{ type: 'uri'; label: string; uri: string } | { type: 'message'; label: string; text: string }>;
}

function convertCardMessage(name: string, payload: AssetPayloadInput, template=false): AssetConversion {
  const count=(value:string)=>template?countInterpolationTemplateCharacters(value):[...value].length;
  const shapeError = validateAssetPayload('card_message', payload);
  if (shapeError) return { ok: false, error: shapeError };
  const cards = (payload.cards as AssetCardInput[]).map((card) => ({
    imageUrl: text(card.imageUrl),
    title: text(card.title),
    description: text(card.description),
    actionLabel: text(card.actionLabel),
    actionUrl: text(card.actionUrl),
    actionType: card.actionType ?? 'uri',
    actionText: text(card.actionText),
    tapExtras: card.tapExtras,
  }));

  // 画像の有無は全部そろえる決まり。1枚だけ違うと、その枚だけ高さが
  // 違って崩れる（従来型カルーセルの検証と同じ）。
  const withImage = cards.filter((card) => card.imageUrl).length;
  if (withImage > 0 && withImage < cards.length) {
    return { ok: false, error: '画像は全部のパネルに入れるか、全部に入れないかのどちらかにしてください' };
  }

  const columns: CarouselColumn[] = [];
  for (let index = 0; index < cards.length; index++) {
    const card = cards[index];
    const body = card.description || card.title;
    if (!body) return { ok: false, error: `パネル${index + 1}の説明を入力してください` };
    if (!['uri', 'message'].includes(String(card.actionType))) return { ok: false, error: `パネル${index + 1}はURLまたはメッセージを選んでください` };
    if (card.actionType === 'message' && (!card.actionText || count(card.actionText) > 300)) return { ok: false, error: `パネル${index + 1}の送る文章は1〜300文字で入力してください` };
    if (card.actionType !== 'message' && !card.actionUrl) return { ok: false, error: `パネル${index + 1}のリンク先を入力してください（配信で開くページ）` };
    if (card.actionType !== 'message' && !httpsUrl(card.actionUrl)) {
      return { ok: false, error: `パネル${index + 1}のリンク先は https:// から始まるURLにしてください` };
    }
    // タイトルか画像があると本文に使える文字数が半分になる（LINE の決まり）。
    const textMax = card.title || card.imageUrl ? 60 : 120;
    if (count(body) > textMax) {
      return { ok: false, error: `パネル${index + 1}の説明は${textMax}文字までです（いまは${count(body)}文字）` };
    }
    if(count(card.title)>40||count(card.actionLabel)>20)return {ok:false,error:`パネル${index+1}のタイトルは40文字、ボタンは20文字までです`};
    columns.push({
      ...(card.imageUrl ? { thumbnailImageUrl: card.imageUrl } : {}),
      ...(card.title ? { title: card.title } : {}),
      text: body,
      actions: [card.actionType === 'message'
        ? { type: 'message', label: card.actionLabel || '送る', text: card.actionText, ...(card.tapExtras ? { tapExtras: card.tapExtras } : {}) }
        : { type: 'uri', label: card.actionLabel || '詳しく見る', uri: card.actionUrl, ...(card.tapExtras ? { tapExtras: card.tapExtras } : {}) }],
    });
  }

  if (payload.moreCard === true) {
    // 「もっと見る」に専用のリンク先は持たない。ふつうは全部のパネルが
    // 同じ案内のページを開くので、先頭のリンク先へ寄せる。どこにも
    // リンク先が無ければ、付けたままでは送れないことを伝える。
    const moreUrl = cards.map((card) => card.actionUrl).find((url) => url);
    if (!moreUrl) {
      return { ok: false, error: '「もっと見る」のリンク先にするため、どれかのパネルにリンク先を入力してください' };
    }
    columns.push({
      text: 'もっと見る',
      actions: [{ type: 'uri', label: 'もっと見る', uri: moreUrl }],
    });
  }

  const altTextSource=columns[0]?.title || columns[0]?.text || name || 'カルーセル';
  const altText = template?altTextSource:altTextSource.slice(0,400);
  return { ok: true, message: { messageType: 'carousel', messageContent: JSON.stringify(columns), altText } };
}

export function richMessageActions(payload: AssetPayloadInput, height: number, template=false): { actions?: Record<string, unknown>[]; error?: string } {
  const taps = Array.isArray(payload.tapAreas) ? payload.tapAreas : [];
  if (taps.length > 50) return { error: 'タップ範囲は50個までです' };
  const actions: Record<string, unknown>[] = [];
  for (const [index, tap] of taps.entries()) {
    if (!tap || typeof tap !== 'object') return { error: `タップ範囲${index + 1}を確認してください` };
    const area = tap as Record<string, unknown>;
    const raw = [area.x, area.y, area.width, area.height];
    if (raw.some(v => typeof v !== 'number' || !Number.isFinite(v))) return { error: `タップ範囲${index + 1}の座標を数値で入力してください` };
    const [x, y, w, h] = raw as number[];
    const percent = payload.coordinateUnit !== 'px';
    const maxX = percent ? 100 : 1040;
    const maxY = percent ? 100 : height;
    if (x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > maxX + 0.02 || y + h > maxY + 0.02) return { error: `タップ範囲${index + 1}が画像の外にはみ出しています` };
    if (area.actionType === 'none') continue;
    const left = Math.round(percent ? x * 10.4 : x);
    const top = Math.round(percent ? y * height / 100 : y);
    const right = Math.min(1040, Math.round(percent ? (x + w) * 10.4 : x + w));
    const bottom = Math.min(height, Math.round(percent ? (y + h) * height / 100 : y + h));
    if (right <= left || bottom <= top) return { error: `タップ範囲${index + 1}が小さすぎます` };
    const action = { ...(area.tapExtras ? { tapExtras: area.tapExtras } : {}), area: { x: left, y: top, width: right - left, height: bottom - top }, ...(text(area.label) ? { label: template?text(area.label):text(area.label).slice(0,100) } : {}) };
    if (area.actionType === 'uri') {
      const uri = text(area.uri ?? area.value ?? area.linkUri);
      if (!/^(https?:|line:|tel:)/i.test(uri) || uri.length > 1000) return { error: `タップ範囲${index + 1}のリンク先を確認してください` };
      actions.push({ ...action, type: 'uri', linkUri: uri });
    } else if (area.actionType === 'message') {
      const message = text(area.text ?? area.value);
      if (!message || (template?countInterpolationTemplateCharacters(message):[...message].length) > 400) return { error: `タップ範囲${index + 1}の送る文章は1〜400文字で入力してください` };
      actions.push({ ...action, type: 'message', text: message });
    } else return { error: `タップ範囲${index + 1}はURLまたはメッセージを選んでください。イメージマップはpostbackに対応していません` };
  }
  return { actions };
}

function convertRichMessage(name: string, payload: AssetPayloadInput, template=false): AssetConversion {
  const baseUrl = text(payload.baseUrl);
  const size = payload.baseSize as { width?: unknown; height?: unknown } | undefined;
  if (!httpsUrl(baseUrl) || baseUrl.length > 2000 || !size || size.width !== 1040 || !Number.isInteger(size.height) || Number(size.height) <= 0) {
    return { ok: false, error: 'リッチメッセージの画像サイズを準備してください。素材を保存し直してください' };
  }
  const result = richMessageActions(payload, Number(size.height), template);
  if (result.error) return { ok: false, error: result.error };
  if (!result.actions?.length) return { ok:false,error:'タップ範囲にURLかメッセージを1つ以上設定してください' };
  const altTextSource=text(payload.description)||name||'リッチメッセージ';
  const altText=template?altTextSource:altTextSource.slice(0,1500);
  return { ok: true, message: { messageType: 'imagemap', altText, messageContent: JSON.stringify({ baseUrl, baseSize: size, actions: result.actions, altText }) } };
}

/** クーポンのカードで使う緑（特典の文字とボタン）。 */
const COUPON_COLOR = '#2E7A45';

/**
 * お客さまに届くクーポンのカード。管理画面の見本もこれを描くので、見本と実物の中身はずれない。
 * ここでは中身を確かめない（作成中の見本でも呼ぶ）。送る時は convertCoupon が先に確かめる。
 */
export function couponCardBubble(payload: AssetPayloadInput, name: string) {
  // コード・利用ガイドはカードに出さず、お客さまの詳細で見せる。押しただけでは使用済みにならない。
  const view = couponPresentation(payload, name);
  const title = text(payload.title) || name || 'クーポン';
  const open = { type: 'uri', label: 'クーポンを見る', uri: couponViewUrl(text(payload.assetId)) };
  const badges = hasCouponPresentation(payload) ? [view.kindLabel, view.countLabel].filter(Boolean) : [];
  const badge = (value: string, main: boolean) => ({ type: 'box', layout: 'vertical', flex: 0, cornerRadius: '4px', paddingTop: '2px', paddingBottom: '2px', paddingStart: '8px', paddingEnd: '8px',
    backgroundColor: main ? '#E6F3EA' : '#F1F2F4', contents: [{ type: 'text', text: value, size: 'xs', color: main ? COUPON_COLOR : '#4A5565' }] });
  const body: Record<string, unknown>[] = [
    ...(badges.length ? [{ type: 'box', layout: 'horizontal', spacing: 'sm', contents: badges.map((value, index) => badge(value, index === 0 && Boolean(view.kindLabel))) }] : []),
    { type: 'text', text: title, weight: 'bold', wrap: true },
    ...(view.beforePrice ? [{ type: 'text', text: view.beforePrice, decoration: 'line-through', size: 'sm', color: '#4A5565' }] : []),
    ...(view.benefit ? [{ type: 'text', text: view.benefit, weight: 'bold', size: 'xxl', color: COUPON_COLOR, wrap: true }] : []),
    ...(!hasCouponPresentation(payload) && text(payload.description) ? [{ type: 'text', text: text(payload.description), wrap: true }] : []),
    { type: 'separator' },
    { type: 'text', text: `期限　${view.periodCard || '—'}`, size: 'sm', weight: 'bold', wrap: true },
    ...(view.conditions ? [{ type: 'text', text: `条件　${view.conditions}`, size: 'sm', color: '#4A5565', wrap: true }] : []),
  ];
  return { type: 'bubble',
    ...(text(payload.imageUrl) ? { hero: { type: 'image', url: text(payload.imageUrl), size: 'full', aspectRatio: '1:1', aspectMode: 'cover', action: open } } : {}),
    body: { type: 'box', layout: 'vertical', spacing: 'md', contents: body, action: open },
    footer: { type: 'box', layout: 'vertical', contents: [{ type: 'button', style: 'primary', color: COUPON_COLOR, action: open }] },
  };
}

function convertCoupon(name: string, payload: AssetPayloadInput, template=false): AssetConversion {
  const assetId = text(payload.assetId);
  if (!assetId) return { ok: false, error: 'クーポンを素材として保存してから選んでください' };
  const error = couponPayloadError(payload);
  if (error) return { ok: false, error };
  const title = text(payload.title) || name || 'クーポン';
  const bubble = couponCardBubble(payload, name);
  const sizeError = validateFlexMessage(template?maskInterpolationTextPropertiesForValidation(bubble):bubble);
  if (sizeError) return {ok:false,error:sizeError};
  return { ok: true, message: { messageType: 'flex', messageContent: JSON.stringify(bubble), altText: template?title:title.slice(0,400) } };
}

/** 下書きでは未入力を許し、入力済みの値の形と送信できない抽選設定を確認する。 */
export function couponDraftPayloadError(payload: AssetPayloadInput): string | null {
  for (const key of ['title', 'description', 'conditions', 'instructions', 'imageUrl', 'startsAt', 'endsAt'] as const) {
    if (payload[key] != null && typeof payload[key] !== 'string') return 'クーポンの入力内容を確認してください';
  }
  if (payload.couponType != null && payload.couponType !== 'none' && !isCouponType(payload.couponType)) return 'クーポンの種類を選び直してください';
  for (const key of ['discount', 'cashback'] as const) {
    const value = payload[key];
    if (value == null) continue;
    if (typeof value !== 'object' || Array.isArray(value)) return '特典の入力内容を確認してください';
    const detail = value as Record<string, unknown>;
    const modes = key === 'discount' ? ['none', 'amount', 'percent', 'price'] : ['none', 'amount', 'percent'];
    if (typeof detail.mode !== 'string' || !modes.includes(detail.mode)) return '特典の表示方法を選び直してください';
    for (const field of ['amountYen', 'percent', 'beforeYen', 'afterYen']) {
      if (detail[field] != null && !Number.isSafeInteger(detail[field])) return '特典の金額や割合は整数で入力してください';
    }
  }
  if (payload.code != null && (typeof payload.code !== 'object' || Array.isArray(payload.code)
    || typeof (payload.code as Record<string, unknown>).text !== 'string')) return 'クーポンコードの入力内容を確認してください';
  if (payload.oncePerFriend != null && typeof payload.oncePerFriend !== 'boolean') return '使える回数の指定を確認してください';
  if (payload.maxUsesPerFriend != null && (!Number.isSafeInteger(payload.maxUsesPerFriend) || Number(payload.maxUsesPerFriend) < 1)) return '使える回数は1以上の整数で入力してください';
  if (text(payload.imageUrl) && !httpsUrl(text(payload.imageUrl))) return 'クーポンの画像は https:// から始めてください';
  if (payload.lottery != null && payload.lottery !== false) return '抽選クーポンはまだ送れません。抽選を外してください';
  if (payload.visibility != null && payload.visibility !== 'friends' && payload.visibility !== 'link') return '公開範囲を確認してください';
  if (payload.openToAll != null && typeof payload.openToAll !== 'boolean') return 'クーポン画面に出す相手を選び直してください';
  if (payload.useActions != null && !Array.isArray(payload.useActions)) return 'クーポンを使ったときの処理を確認してください';
  for (const value of [payload.startsAt, payload.endsAt]) {
    if (text(value) && !Number.isFinite(couponDate(text(value)))) return 'クーポンの日付を確認してください';
  }
  return null;
}

/** 日付入力は日本時間。期限・上限を欠いたクーポンを文章に落とさない。 */
export function couponPayloadError(payload: AssetPayloadInput): string | null {
  if (!text(payload.description)) return 'クーポンの内容を入力してください';
  const presentationError = couponPresentationError(payload);
  if (presentationError) return presentationError;
  const from = couponDate(text(payload.startsAt));
  const until = couponDate(text(payload.endsAt));
  if (!Number.isFinite(from) || !Number.isFinite(until) || until <= from) return 'クーポンの開始と終了を正しい順で入力してください';
  if (payload.maxUsesPerFriend != null && (!Number.isSafeInteger(payload.maxUsesPerFriend) || Number(payload.maxUsesPerFriend) < 1)) return '使える回数は1以上の整数で入力してください';
  if (text(payload.imageUrl) && !httpsUrl(text(payload.imageUrl))) return 'クーポンの画像は https:// から始めてください';
  if (payload.lottery === true) return '抽選クーポンはまだ送れません。抽選を外してください';
  return null;
}
export function couponDate(value: string): number {
  if (!value) return NaN;
  return Date.parse(/(?:Z|[+-]\d{2}:\d{2})$/.test(value) ? value : `${value.replace(' ', 'T')}${value.length === 10 ? 'T00:00:00' : ''}+09:00`);
}

function convertResearch(name: string, payload: AssetPayloadInput, template=false): AssetConversion {
  const assetId = text(payload.assetId);
  if (!assetId) return { ok: false, error: 'リサーチを保存して公開してから選んでください' };
  try { researchFormLayout(assetId, 1, name, payload as Record<string, unknown>); } catch (error) { return { ok: false, error: error instanceof Error ? error.message : '質問を確認してください' }; }
  const description = text(payload.description) || '質問への回答をお願いします';
  const bubble = { type: 'bubble', body: { type: 'box', layout: 'vertical', contents: [
    { type: 'text', text: name || 'リサーチ', weight: 'bold', wrap: true },
    { type: 'text', text: description, wrap: true },
  ] }, footer: { type: 'box', layout: 'vertical', contents: [
    { type: 'button', style: 'primary', action: { type: 'uri', label: '回答する', uri: `https://liff.line.me/{{liff_id}}/?page=research&researchId=${encodeURIComponent(assetId)}` } },
  ] } };
  const sizeError = validateFlexMessage(template?maskInterpolationTextPropertiesForValidation(bubble):bubble);
  if (sizeError) return { ok: false, error: sizeError };
  return { ok: true, message: { messageType: 'flex', messageContent: JSON.stringify(bubble), altText: template?(name||description):(name || description).slice(0, 400) } };
}

/**
 * 配信用素材を、LINE へそのまま渡せる種別と中身に直す。
 *
 * 画面の保存（1吹き出しのときの中身）と Worker の複数吹き出し解析が、
 * どちらもこの関数を通る。ここで弾かれた理由は、そのまま利用者への
 * 直し方（どのパネルの何を直すか）になる。
 */
export function convertBroadcastAsset(
  kind: BroadcastAssetKind,
  name: string,
  payload: AssetPayloadInput,
  options:{template?:boolean}={},
): AssetConversion {
  if (kind === 'card_message') return convertCardMessage(name, payload, options.template);
  if (kind === 'rich_message') return convertRichMessage(name, payload, options.template);
  if (kind === 'coupon') return convertCoupon(name, payload, options.template);
  return convertResearch(name, payload, options.template);
}

/** 素材の種類か（送信用の種別への変換が要るもの）。 */
export function isBroadcastAssetKind(value: unknown): value is BroadcastAssetKind {
  return value === 'rich_message' || value === 'card_message' || value === 'coupon' || value === 'research';
}
