import { jstNow, type Broadcast } from '@line-crm/db';
import { convertBroadcastAsset, hasTapExtras, isBroadcastAssetKind, isPerRecipientInterpolation, isRecipientReservationInterpolation, listInterpolations, type AssetPayloadInput, type TapExtras } from '@line-crm/shared';
import { RELEASE_RESERVATION_PIN_SQL } from '../../services/common-var-snapshot.js';
import type { BroadcastMessagePart } from './broadcast-message-set.js';
import { parseMessageTree } from '../../services/tap-extra-links.js';
import { releaseQuotaSlot } from './broadcast-quota-guard.js';

/**
 * 追加処理（押されたらタグを付ける・スコアを変える）は、全員が同じリンクを使う時だけ動く。
 * 人ごとに違う値と重なった配信と、クリックの計測を切った配信は、追加処理を黙って外さず、送る前に止める。
 */
export const TAP_EXTRAS_CONFLICT = '押されたときの追加処理が付いているため、送れません';

const NEEDS_TRACKING = 'クリックの計測がオフのまま';

export class BroadcastTapExtrasError extends Error {}

function valueLabel(name: string): string {
  if (name === 'name') return '名前';
  if (name.startsWith('answer:')) return 'フォームの回答';
  if (isRecipientReservationInterpolation(name)) return '予約の内容';
  if (/^[#/]/.test(name)) return '条件で変わる値';
  return '友だち情報';
}

const shorten = (label: string): string => [...label].length > 20 ? `${[...label].slice(0, 20).join('')}…` : label;

/** 追加処理が動かない場所。isPersonal が無い時は、受け取り側が行う物の他の全部を返す。 */
export function tapExtrasPlaces(tree: unknown, isPersonal?: (name: string) => boolean): string[] {
  const found: string[] = [];
  let order = 0;
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) { value.forEach(visit); return; }
    if (!value || typeof value !== 'object') return;
    const node = value as Record<string, unknown>;
    if (hasTapExtras(node.tapExtras as TapExtras | undefined)) {
      order += 1;
      const [target, kind] = node.type === 'message' ? [node.text, '送る文章']
        : node.type === 'postback' ? [node.data, '押したときの値'] : [node.uri ?? node.linkUri, 'リンク'];
      // クーポンと質問は受け取り側が追加処理を行うので、ここでは重ならない。
      const handledByReceiver = node.type === 'postback' && /^(coupon_use|sq):/.test(String(node.data ?? ''));
      const values = typeof target === 'string' && !handledByReceiver && isPersonal
        ? [...new Set(listInterpolations(target).filter(isPersonal).map(valueLabel))] : [];
      const label = typeof node.label === 'string' && node.label.trim() ? `「${shorten(node.label.trim())}」` : `追加処理の${order}つ目の場所`;
      if (values.length) found.push(`${label}の${kind}（${values.join('・')}）`);
      else if (!isPersonal && !handledByReceiver) found.push(label);
    }
    for (const [key, child] of Object.entries(node)) if (key !== 'tapExtras') visit(child);
  };
  visit(tree);
  return found;
}

export function messageTree(part: Pick<BroadcastMessagePart, 'messageType' | 'messageContent'>): unknown {
  try {
    const tree = parseMessageTree(part.messageContent) as AssetPayloadInput & { assetName?: string };
    if (!isBroadcastAssetKind(part.messageType)) return tree;
    const converted = convertBroadcastAsset(part.messageType, tree.assetName ?? '', tree, { template: true });
    return converted.ok ? JSON.parse(converted.message.messageContent) : null;
  } catch {
    // 読めない本文は、本文の検査が先に理由を出す。
    return null;
  }
}

// 画面は長すぎる理由を出さないので、場所は2つまで並べて残りは数で伝える。
const listPlaces = (found: string[]): string => found.slice(0, 2).join('、') + (found.length > 2 ? `、ほか${found.length - 2}か所` : '');

/** 人ごとの値と重なった場所がある時だけ、直し方を含む理由を返す。 */
export function tapExtrasConflictReason(places: string[]): string | null {
  return places.length
    ? `${listPlaces(places)}は、人によって変わる値が入ったまま${TAP_EXTRAS_CONFLICT}。かっこの中の値か、追加処理のどちらかを外してください。`
    : null;
}

/** 送れない時だけ、どのボタンの何を直せばよいかを返す。計測を切ると、追加処理を始めるきっかけが無くなる。 */
export function tapExtrasProblem(parts: BroadcastMessagePart[], trackLinks: boolean): string | null {
  const found: string[] = [];
  let bubble = 0;
  let textId: string | null = null;
  for (const part of parts) {
    // 長い文章の自動分割は、画面では1つの吹き出しのまま。
    const split = part.messageType === 'text' && textId !== null && part.id.startsWith(`${textId}-`);
    if (!split) bubble += 1;
    if (!split) textId = part.messageType === 'text' ? part.id : null;
    if (part.messageType === 'text' || !part.messageContent.includes('"tapExtras"')) continue;
    found.push(...tapExtrasPlaces(messageTree(part), trackLinks ? isPerRecipientInterpolation : undefined).map((place) => `吹き出し${bubble}の${place}`));
  }
  if (trackLinks) return tapExtrasConflictReason(found);
  return found.length
    ? `${listPlaces(found)}は、${NEEDS_TRACKING}${TAP_EXTRAS_CONFLICT}。計測をオンにするか、追加処理を外してください。`
    : null;
}

export function tapExtrasErrorBody(reason: string) {
  return { success: false as const, code: reason.includes(NEEDS_TRACKING) ? 'TAP_EXTRAS_NEED_TRACKING' : 'TAP_EXTRAS_PER_RECIPIENT', error: reason };
}

/** 1人にでも届いた、または届いたか分からない配信か。 */
export async function broadcastReachedAnyone(db: D1Database, broadcastId: string): Promise<boolean> {
  const row = await db.prepare(`SELECT EXISTS(SELECT 1 FROM broadcasts WHERE id=? AND (success_count>0 OR line_request_id IS NOT NULL))
    OR EXISTS(SELECT 1 FROM broadcast_send_claims WHERE broadcast_id=? AND (state IN ('sent','unknown') OR (state='claimed' AND dispatched_at IS NOT NULL)))
    OR EXISTS(SELECT 1 FROM messages_log WHERE broadcast_id=? AND direction='outgoing' AND COALESCE(delivery_type,'')<>'test') AS reached`)
    .bind(broadcastId, broadcastId, broadcastId).first<{ reached: number }>();
  return Boolean(row?.reached);
}

/** 届き始めた配信の続きは、途中で止めず残りの人へ届ける。 */
export async function assertTapExtrasKept(db: D1Database, broadcast: Pick<Broadcast, 'id' | 'track_links'>, parts: BroadcastMessagePart[]): Promise<void> {
  const reason = tapExtrasProblem(parts, broadcast.track_links !== 0);
  if (reason && !await broadcastReachedAnyone(db, broadcast.id)) throw new BroadcastTapExtrasError(reason);
}

/** 誰にも送らないまま止め、理由を通知と配信の履歴へ残す。固定済みの宛先がある時は、選び直さずに止める。 */
export async function holdTapExtrasBroadcast(db: D1Database, broadcast: Broadcast, reason: string): Promise<void> {
  const { createNotification, recordBroadcastLifecycleEvent } = await import('@line-crm/db');
  const version = broadcast.lock_version ?? 1;
  const fixed = await db.prepare('SELECT 1 FROM broadcast_send_claims WHERE broadcast_id=? LIMIT 1').bind(broadcast.id).first();
  const change = fixed
    ? db.prepare(`UPDATE broadcasts SET stopped_at=?,batch_offset=0,batch_lock_at=NULL
        WHERE id=? AND status='sending' AND stopped_at IS NULL AND lock_version=?`).bind(jstNow(), broadcast.id, version)
    : db.prepare(`UPDATE broadcasts SET status='draft',scheduled_at=NULL,batch_offset=0,batch_lock_at=NULL,${RELEASE_RESERVATION_PIN_SQL}
        WHERE id=? AND status IN ('scheduled','sending') AND stopped_at IS NULL AND lock_version=?`).bind(broadcast.id, version);
  if (!(await change.run()).meta.changes) return;
  if (broadcast.line_account_id) await releaseQuotaSlot(db, broadcast.line_account_id, broadcast.id, { expectedLockVersion: version });
  await recordBroadcastLifecycleEvent(db, { broadcastId: broadcast.id, action: 'stopped', reason, detail: { code: tapExtrasErrorBody(reason).code.toLowerCase() } });
  const accounts: Array<string | null> = broadcast.target_type === 'multi-account-dedup' && broadcast.account_ids
    ? JSON.parse(broadcast.account_ids) as string[] : [broadcast.line_account_id ?? null];
  for (const lineAccountId of accounts) {
    await createNotification(db, { eventType: 'broadcast.stopped_before_send', title: `「${broadcast.title}」を送れませんでした`, body: reason,
      channel: 'dashboard', category: 'error', lineAccountId, metadata: JSON.stringify({ broadcastId: broadcast.id, reason: tapExtrasErrorBody(reason).code.toLowerCase() }) });
  }
}
