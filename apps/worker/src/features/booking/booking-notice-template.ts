import { maskInterpolationTokensForValidation, maskInterpolationTextPropertiesForValidation, isSupportedInterpolation } from '@line-crm/shared';
import { validateTemplateMessage } from '../../services/template-message-validation.js';
import { BOOKING_NOTICE_KINDS, type BookingNoticeKind, type BookingNoticeTemplates, type BookingNoticeSettings, listInterpolations, liffActionUrl } from '@line-crm/shared';
import { getTemplateById, type TemplateRow } from '@line-crm/db';
import { logger } from '@line-crm/shared/server';
import type { Message } from '@line-crm/line-sdk';
import { parseBroadcastMessageParts, buildMessages, renderMessageParts, type BroadcastMessagePart } from '../broadcasts/broadcast-message-set/index.js';
import { resolveSendInterpolationExtra } from '../../services/interpolation-context.js';

export const BOOKING_NOTICE_SETTING_KEY = 'booking.notification_templates';
const VARIABLE_KEYS = ['reservation_datetime','course_name','menu_name','staff_name','guest_count','store_name','reservation_url','meet_url'] as const;
export type BookingNoticeValues = Partial<Record<typeof VARIABLE_KEYS[number], string>>;

/** 壊れた古いLIFF設定で、既定の通知まで止めない。 */
export function bookingNoticeHistoryUrl(liffId: string | null | undefined, event = false): string {
  if (!liffId) return '';
  try {
    const url = new URL(liffActionUrl({ kind: 'booking_history', liffId }));
    if (event) { url.search = ''; url.searchParams.set('page', 'event-me'); }
    return url.toString();
  } catch { return ''; }
}

export function readNoticeTemplates(input: unknown): BookingNoticeTemplates | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const output: BookingNoticeTemplates = {};
  for (const [key, id] of Object.entries(input)) {
    if (!(BOOKING_NOTICE_KINDS as readonly string[]).includes(key) || typeof id !== 'string' || !id.trim() || id.length > 200) return null;
    output[key as BookingNoticeKind] = id;
  }
  return output;
}

async function storedSettings(db: D1Database, accountId: string): Promise<{ version: number; templates: BookingNoticeTemplates }> {
  const row = await db.prepare('SELECT value FROM account_settings WHERE line_account_id=? AND key=?')
    .bind(accountId, BOOKING_NOTICE_SETTING_KEY).first<{ value: string }>();
  if (!row) return { version: 0, templates: {} };
  const data = JSON.parse(row.value);
  const templates = readNoticeTemplates(data.templates);
  if (!templates || !Number.isSafeInteger(data.version) || data.version < 1) throw new Error('booking_notice_settings_invalid');
  return { version: data.version, templates };
}

/** live列だけを読む。下書き・他店・アーカイブは使わない。 */
export async function noticeTemplate(db: D1Database, accountId: string, id: string): Promise<TemplateRow | null> {
  const row = await getTemplateById(db, id);
  return row && row.line_account_id === accountId && row.published_version > 0 ? row : null;
}

function normalizeBookingVariables(content: string): string {
  return content.replace(/\{\{\s*(reservation_datetime|course_name|menu_name|staff_name|guest_count|store_name|reservation_url|meet_url)\s*\}\}/g, (_m, key: string) => `{{var.${key}}}`);
}

export function noticeTemplateParts(row: TemplateRow): BroadcastMessagePart[] {
  // 質問・タップ後の動きは別の実行契約を必要とするため、本文だけの送信に混ぜない。
  if (row.question_json || row.carousel_actions_json && row.carousel_actions_json !== '{}'
    || row.carousel_tap_limit_mode !== 'none') throw new Error('質問やタップ後の処理があるテンプレートは、予約のお知らせでは使えません');
  // 素材変換より先にURLを仮置換し、変換後に元の差し込みへ戻す。
  const marker = `https://booking-notice.invalid/${crypto.randomUUID()}/`;
  const prepare = (content: string) => normalizeBookingVariables(content).replace(/\{\{\s*var\.(reservation_url|meet_url)\s*\}\}/g, (_match, key: string) => `${marker}${key}`);
  const restore = (content: string) => content.replaceAll(`${marker}reservation_url`, '{{var.reservation_url}}').replaceAll(`${marker}meet_url`, '{{var.meet_url}}');
  assertBodyOnly(row.message_type !== 'text' && /^[\s]*[\[{]/.test(row.message_content) ? JSON.parse(row.message_content) : null);
  if (['research', 'coupon'].includes(row.message_type)) throw new Error('質問やクーポンは予約のお知らせでは使えません');
  if (row.message_bubbles_json) assertBodyOnly(JSON.parse(row.message_bubbles_json));
  const parts = parseBroadcastMessageParts({ messageType: row.message_type, messageContent: prepare(row.message_content),
    messageBubblesJson: row.message_bubbles_json ? prepare(row.message_bubbles_json) : null })
    .map(part => ({ ...part, messageContent: restore(part.messageContent), altText: part.altText ? restore(normalizeBookingVariables(part.altText)) : part.altText }));
  validateNoticeParts(parts, true);
  return parts;
}

/** 配信側のタップ処理・回答記録を必要とする素材は本文送信では実行できない。 */
function assertBodyOnly(value: unknown): void {
  if (!value || typeof value !== 'object') return;
  const record = value as Record<string, unknown>;
  if (['research', 'coupon'].includes(String(record.type)) || ['tapExtras', 'questions', 'answerActions', 'choiceTapExtras', 'useActions'].some(key => key in record)
    || record.type === 'postback' && typeof record.data === 'string' && record.data.startsWith('coupon_use:')) throw new Error('質問やタップ後の処理があるテンプレートは、予約のお知らせでは使えません');
  for (const child of Object.values(record)) assertBodyOnly(child);
}
function assertMessageUris(value: unknown): void {
  if (!value || typeof value !== 'object') return;
  const record = value as Record<string, unknown>;
  for (const [key, child] of Object.entries(record)) {
    if ((key === 'uri' && record.type === 'uri' || key === 'linkUri') && (typeof child !== 'string' || !/^(https?:|line:|tel:)/i.test(child) || child.length > 1000)) throw new Error('ボタンのURLを確認してください');
    assertMessageUris(child);
  }
}

function validateNoticeParts(parts: BroadcastMessagePart[], sample = false): void {
  const validationParts=sample?parts.map(part=>{
    const content=part.messageContent.replace(/\{\{\s*var\.(reservation_url|meet_url)\s*\}\}/g,'https://example.invalid/sample');
    const checked=validateTemplateMessage(part.messageType,content,true,'template');
    if(!checked.ok)throw new Error(checked.error);
    let copy=maskInterpolationTokensForValidation(content);
    if(part.messageType!=='text'&&/^\s*[\[{]/.test(content)) {
      try {copy=JSON.stringify(maskInterpolationTextPropertiesForValidation(JSON.parse(content)));}
      catch {throw new Error('メッセージの中身を正しいJSON形式で入力してください');}
    }
    return {...part,messageContent:copy,altText:part.altText?maskInterpolationTokensForValidation(part.altText):part.altText};
  }):parts;
  for (const part of validationParts) {
    if (!['text','image','imagemap','flex','location','video','audio','sticker','carousel','rich_message','rich_video','card_message'].includes(part.messageType)) throw new Error('この種類のテンプレートは使えません');
    if (part.messageType !== 'text' && /^[\s]*[\[{]/.test(part.messageContent)) assertBodyOnly(JSON.parse(part.messageContent));
    const checked = validateTemplateMessage(part.messageType, part.messageContent,true,sample?'template':'resolved');
    if (!checked.ok) throw new Error(checked.error);
    if (part.messageType === 'text' && (!part.messageContent.trim() || [...part.messageContent].length > 5000)) throw new Error('本文の文字数を確認してください');
    if (part.messageType === 'carousel') {
      const parsed = JSON.parse(part.messageContent);
      const columns = Array.isArray(parsed) ? parsed : parsed.columns;
      if (!Array.isArray(columns) || columns.length < 1 || columns.length > 10) throw new Error('カルーセルは1〜10枚で作ってください');
      let actionCount: number | undefined;
      for (const col of columns) {
        if (!col || typeof col.text !== 'string' || !col.text.trim() || [...col.text].length > (col.title || col.thumbnailImageUrl ? 60 : 120)
          || col.title && (typeof col.title !== 'string' || [...col.title].length > 40)
          || !Array.isArray(col.actions) || col.actions.length < 1 || col.actions.length > 3
          || actionCount !== undefined && actionCount !== col.actions.length) throw new Error('カルーセルの文字数とボタンの数を確認してください');
        if (Boolean(col.title) !== Boolean(columns[0].title) || Boolean(col.thumbnailImageUrl) !== Boolean(columns[0].thumbnailImageUrl)) throw new Error('カルーセルのタイトルと画像の有無をそろえてください');
        actionCount = col.actions.length;
        for (const action of col.actions) {
          if (!action || typeof action.label !== 'string' || !action.label.trim() || [...action.label].length > 20
            || !['uri','message','postback','datetimepicker','clipboard'].includes(action.type)
            || action.type === 'uri' && (typeof action.uri !== 'string' || !/^(https?:|line:|tel:)/.test(action.uri))
            || action.type === 'datetimepicker' && (!['date','time','datetime'].includes(action.mode) || typeof action.data !== 'string' || action.data.length > 300)
            || action.type === 'clipboard' && (typeof action.clipboardText !== 'string' || !action.clipboardText || action.clipboardText.length > 1000)
            || action.type === 'message' && (typeof action.text !== 'string' || !action.text || action.text.length > 300)
            || action.type === 'postback' && (typeof action.data !== 'string' || !action.data || action.data.length > 300)) throw new Error('カルーセルのボタンを確認してください');
        }
      }
    }
  }
  const messages = buildMessages(validationParts); // Flex・素材の変換も、配信と同じ組立器を通す。
  for (const [index, message] of messages.entries()) {
    assertBodyOnly(message);
    assertMessageUris(message);
    if (message.type === 'text' && validationParts[index].messageType !== 'text') throw new Error('テンプレートの中身を確認してください');
    if (message.type === 'image' && (![message.originalContentUrl, message.previewImageUrl].every(value => typeof value === 'string' && /^https:\/\//.test(value)))) throw new Error('画像のURLを確認してください');
  }
}

export async function readBookingNoticeSettings(db: D1Database, accountId: string): Promise<BookingNoticeSettings> {
  const saved = await storedSettings(db, accountId);
  const unavailable: BookingNoticeKind[] = [], names: BookingNoticeSettings['names'] = {};
  for (const kind of BOOKING_NOTICE_KINDS) {
    const id = saved.templates[kind];
    if (!id) continue;
    const row = await noticeTemplate(db, accountId, id);
    try { if (!row) throw new Error('unavailable'); noticeTemplateParts(row); names[kind] = row.name; }
    catch { unavailable.push(kind); }
  }
  return { ...saved, unavailable, names };
}

export async function saveBookingNoticeSettings(db: D1Database, accountId: string, expectedVersion: number, templates: BookingNoticeTemplates) {
  for (const id of new Set(Object.values(templates))) {
    const row = await noticeTemplate(db, accountId, id);
    if (!row) throw new Error('この店の公開済みテンプレートを選んでください');
    noticeTemplateParts(row);
  }
  const value = JSON.stringify({ version: expectedVersion + 1, templates });
  const statement = expectedVersion === 0
    ? db.prepare('INSERT OR IGNORE INTO account_settings(id,line_account_id,key,value) VALUES(?,?,?,?)')
      .bind(crypto.randomUUID(), accountId, BOOKING_NOTICE_SETTING_KEY, value)
    : db.prepare(`UPDATE account_settings SET value=?,confirmation_revision=confirmation_revision+1,updated_at=strftime('%Y-%m-%dT%H:%M:%f','now')
        WHERE line_account_id=? AND key=? AND json_extract(value,'$.version')=?`)
      .bind(value, accountId, BOOKING_NOTICE_SETTING_KEY, expectedVersion);
  return (await statement.run()).meta.changes === 1;
}

/** 選択なしはそのまま。解決失敗は個人情報を記録せず既定文へ戻す。送信そのものの失敗で別本文を再送しない。 */
export async function bookingNoticeMessages(db: D1Database, input: {
  accountId: string; to: string; reservationFeature?:'booking'|'events'|'restaurant_test'; kind: BookingNoticeKind; values: BookingNoticeValues; fallback: Message[]; now?: Date;
}): Promise<Message[]> {
  try {
    const settings = await storedSettings(db, input.accountId);
    const id = settings.templates[input.kind];
    if (!id) return input.fallback;
    const row = await noticeTemplate(db, input.accountId, id);
    if (!row) throw new Error('unavailable');
    const parts = noticeTemplateParts(row);
    const friend = await db.prepare(`SELECT id,display_name FROM friends WHERE line_account_id=? AND line_platform_user_id=?`)
      .bind(input.accountId, input.to).first<{ id: string; display_name: string | null }>();
    const account = await db.prepare('SELECT name,liff_id FROM line_accounts WHERE id=?').bind(input.accountId)
      .first<{ name: string; liff_id: string | null }>();
    if (!friend || !account) throw new Error('recipient_unavailable');
    const values = Object.fromEntries(VARIABLE_KEYS.map(key => [key, input.values[key] ?? (key === 'store_name' ? account.name : '')]));
    const content = parts.map(part => `${part.messageContent}\n${part.altText ?? ''}`).join('\n');
    const variables = listInterpolations(content);
    if (variables.includes('var.reservation_url') && !values.reservation_url.trim()
      || variables.includes('liff_id') && !account.liff_id
      || variables.includes('name') && !friend.display_name) throw new Error('required_variable_unavailable');
    const scanned = content.replace(/\{\{\s*var\.([a-z][a-z0-9_]*)\s*\}\}/g, (match, key: string) => key in values ? '' : match);
    const reservationValues={...values,course_name:input.values.course_name??input.values.menu_name??'',menu_name:input.values.menu_name??input.values.course_name??''};
    const extra = await resolveSendInterpolationExtra(db, friend.id, scanned, { kind: 'notification', id: row.id,expectedAccountId:input.accountId,reservationFeature:input.reservationFeature??'booking',reservationValues });
    const context = { ...extra, vars: { ...extra.vars, ...values },
      displayName: friend.display_name, accountName: account.name, liffId: account.liff_id, deliveredAt: input.now };
    const rendered = renderMessageParts(parts, context);
    // 未知の差し込みは送らない。値に含まれる {{...}} は再解釈しない。
    if(listInterpolations(content).some(key=>!isSupportedInterpolation(key)))throw new Error('unsupported_variable');
    validateNoticeParts(rendered);
    return buildMessages(rendered);
  } catch {
    const fallbackCode = input.kind === 'requested' ? 'booking_notice_template_fallback_requested'
      : input.kind === 'approved' ? 'booking_notice_template_fallback_approved'
      : input.kind === 'rejected' ? 'booking_notice_template_fallback_rejected'
      : input.kind === 'expired' ? 'booking_notice_template_fallback_expired'
      : input.kind === 'changed' ? 'booking_notice_template_fallback_changed'
      : input.kind === 'day_before' ? 'booking_notice_template_fallback_day_before'
      : input.kind === 'hours_before' ? 'booking_notice_template_fallback_hours_before'
      : input.kind === 'waitlist_invite' ? 'booking_notice_template_fallback_waitlist_invite'
      : input.kind === 'cancelled_by_admin' ? 'booking_notice_template_fallback_cancelled_by_admin'
      : 'booking_notice_template_fallback';
    logger.warn(fallbackCode);
    return input.fallback;
  }
}
