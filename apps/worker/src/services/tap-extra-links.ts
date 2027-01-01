import { getOrCreateAutoTrackedLink, validateScenarioActionReferences } from '@line-crm/db';
import { collectTapExtraTagIds, hasTapExtras, stripTapExtras, tapExtrasError, validateTapExtrasTree, type TapExtras } from '@line-crm/shared';
import { resolveTrackedLinkBaseUrl } from '../lib/link-base-url.js';
import type { SharedLinkResolver } from './shared-link-values.js';

export const PREFIX = 'tapextra1:';

/** 条件の札で区切った本文は、札を除いた形で読む。 */
export function parseMessageTree(content: string): unknown {
  try { return JSON.parse(content); } catch {
    return JSON.parse(content.replace(/\{\{[#/]if_[^}]*\}\}/g, '').replace(/,\s*,/g, ',').replace(/\[\s*,/g, '[').replace(/,\s*\]/g, ']'));
  }
}

/** 計測を通さずに送る時、LINEへ渡せない追加処理の設定だけを取り除く。 */
export function withoutTapExtras<T extends { messageType: string; messageContent: string }>(part: T): T {
  if (part.messageType === 'text' || !part.messageContent.includes('"tapExtras"')) return part;
  return { ...part, messageContent: JSON.stringify(stripTapExtras(JSON.parse(part.messageContent))) };
}

/** 差し込んだ値に残る札を、後の差し込みで読み直させない形でリンクに入れる。 */
export const protectLinkTokens = (url: string): string => url.includes('{{') ? url.replaceAll('{', '%7B').replaceAll('}', '%7D') : url;

/** 保存済み計測リンクの再利用キーに、変更されない追加処理の写しを持つ。 */
export function extrasFromTrackedLink(link: { dedup_key: string | null }): TapExtras | undefined {
  const part = link.dedup_key?.split('|')[1];
  if (!part?.startsWith(PREFIX)) return undefined;
  try {
    const value = JSON.parse(decodeURIComponent(part.slice(PREFIX.length)));
    if (tapExtrasError(value.extras)) return undefined;
    return value.extras;
  } catch { return undefined; }
}

export async function validateTapExtraReferences(db: D1Database, value: unknown, accountId: string | null): Promise<string | null> {
  const error = validateTapExtrasTree(value);
  if (error) return error;
  const ids = collectTapExtraTagIds(value);
  if (ids.length && !(await validateScenarioActionReferences(db, accountId, 'tag', { op: 'add', tagIds: ids })).ok) return '付けるタグを選び直してください';
  return null;
}

/** イメージマップはpostbackを持てないため、計測後に自店のLINE入力欄を開く。
 * https://developers.line.biz/ja/docs/messaging-api/using-line-url-scheme/
 */
async function imagemapTextDestination(db: D1Database, accountId: string | null, text: unknown): Promise<string> {
  const account = accountId ? await db.prepare('SELECT line_basic_id FROM line_accounts WHERE id=? AND is_active=1 AND archived_at IS NULL')
    .bind(accountId).first<{ line_basic_id: string | null }>() : null;
  if (!account?.line_basic_id || !/^@[A-Za-z0-9._-]+$/.test(account.line_basic_id)) {
    throw new Error('テキストの入力欄を開くため、送信先のLINEアカウントのLINE IDを確認してください');
  }
  if (typeof text !== 'string' || !text.trim() || text.length > 400) throw new Error('送る文章は1〜400文字で入力してください');
  return `https://line.me/R/oaMessage/${encodeURIComponent(account.line_basic_id)}/?${encodeURIComponent(text)}`;
}

/** LINEへは独自項目を渡さず、URLとイメージマップのテキストは既存の転送、ほかのテキストはpostbackにする。 */
export async function decorateTapExtras(db: D1Database, tree: unknown, workerUrl: string, accountId: string | null, templateId?: string | null, broadcastId?: string | null, canTrackDestination?: (url: string) => boolean, interpolation?: { resolveShared?: SharedLinkResolver; deferInterpolated?: boolean }): Promise<unknown> {
  if (Array.isArray(tree)) return Promise.all(tree.map(child => decorateTapExtras(db, child, workerUrl, accountId, templateId, broadcastId, canTrackDestination, interpolation)));
  if (!tree || typeof tree !== 'object') return tree;
  let node = tree as Record<string, unknown>;
  const { tapExtras, ...original } = node;
  let rest: Record<string, unknown> = original;
  const extras = tapExtras as TapExtras | undefined;
  if (tapExtrasError(tapExtras)) throw new Error('invalid_tap_extras');
  if (hasTapExtras(extras)) {
    const error = await validateTapExtraReferences(db, { tapExtras: extras }, accountId);
    if (error) throw new Error('tap_extra_tag_unavailable');
    // 回数制限のあるクーポン・質問は、それぞれの受け取り側で実行する。
    const originalData = typeof node.data === 'string' ? node.data : '';
    if (node.type === 'postback' && (/^coupon_use:/.test(originalData) || /^sq:/.test(originalData))) return rest;
    if (node.type !== 'uri' && node.type !== 'postback' && node.type !== 'message') throw new Error('tap_extra_action_unsupported');
    // 差し込みの残る行き先や文章を、そのまま行き先の記録へ入れない。埋まらない時は届き始めた配信の続きだけがここへ来るので、追加処理より正しく届くことを優先する。
    const field = node.type === 'message' ? 'text' : node.type === 'postback' ? 'data' : node.uri !== undefined ? 'uri' : 'linkUri';
    const template = node[field];
    let displayText = node.text;
    if (interpolation && typeof template === 'string' && template.includes('{{')) {
      const filled = interpolation.resolveShared?.(template, field === 'text' ? '' : field) ?? null;
      if (filled === null) return interpolation.deferInterpolated ? node : rest;
      // 見せる文の札は、送る相手ごとの差し込みで1回だけ埋める。
      if (!filled.includes('{{')) displayText = filled;
      node = { ...node, [field]: filled };
      rest = { ...rest, [field]: filled };
    }
    const imagemapMessage = node.type === 'message' && Boolean(node.area);
    const written = imagemapMessage ? await imagemapTextDestination(db, accountId, node.text)
      : node.type === 'uri' ? String(node.uri ?? node.linkUri ?? '') : `${workerUrl.replace(/\/$/, '')}/`;
    if (node.type === 'uri' && canTrackDestination && !canTrackDestination(written)) return rest;
    const destination = protectLinkTokens(written);
    if (!/^https?:\/\//.test(destination)) throw new Error('tap_extra_url_unsupported');
    const scope = PREFIX + encodeURIComponent(JSON.stringify({ extras: { tagIds: [...new Set(extras?.tagIds ?? [])].sort(), scoreChange: extras?.scoreChange ?? null }, broadcastId: broadcastId ?? null, inner: node.type === 'uri' || imagemapMessage ? null : node.type === 'message' ? String(node.text ?? '') : String(node.data ?? '') }));
    const link = await getOrCreateAutoTrackedLink(db, { originalUrl: destination, lineAccountId: accountId, templateId, dedupScope: scope });
    const key = link.short_code ?? link.id;
    if (node.type === 'uri' || imagemapMessage) {
      if (broadcastId) {
        const host = new URL(destination).hostname.replace(/^www\./, '');
        const label = host.length > 20 ? `${host.slice(0, 20)}…` : host;
        await db.prepare(`INSERT INTO broadcast_tracked_links (broadcast_id,tracked_link_id,label,created_at) VALUES (?,?,?,?) ON CONFLICT(broadcast_id,tracked_link_id) DO UPDATE SET label=excluded.label`).bind(broadcastId,link.id,label,new Date().toISOString()).run();
      }
      const base = await resolveTrackedLinkBaseUrl(db, workerUrl);
      if (imagemapMessage) {
        const { text: _text, ...action } = rest;
        return { ...action, type: 'uri', linkUri: `${base}/t/${key}` };
      }
      return { ...rest, [node.linkUri !== undefined ? 'linkUri' : 'uri']: `${base}/t/${key}` };
    }
    const data = `tx=${key}`;
    if (data.length > 300) throw new Error('tap_extra_postback_too_long');
    const { text: _text, ...action } = rest;
    return { ...action, type: 'postback', data, ...(node.type === 'message' ? { displayText } : {}) };
  }
  return Object.fromEntries(await Promise.all(Object.entries(rest).map(async ([key, child]) => [key, await decorateTapExtras(db, child, workerUrl, accountId, templateId, broadcastId, canTrackDestination, interpolation)])));
}
