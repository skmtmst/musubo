import type { TemplateRow } from '@line-crm/db';
import { renderEventNotificationText } from '../../services/event-booking-notifier.js';
import { renderNotificationText } from '../../features/booking/booking-notifier/index.js';
import { BOOKING_NOTICE_KINDS } from '@line-crm/shared';
import { readNotificationStyle } from '../../services/notification-words.js';
import { BOOKING_SETTINGS_KEY } from '@line-crm/shared';
import type { Hono } from 'hono';
import type { Env } from '../../worker-env.js';
import { requirePermission } from '../../middleware/role-guard.js';
import { resolveAccountIdAdmin } from './identity.js';
import { readBookingNoticeSettings, readNoticeTemplates, saveBookingNoticeSettings, noticeTemplate, noticeTemplateParts } from '../../features/booking/booking-notice-template/index.js';
import { logger } from '@line-crm/shared/server';
import { inputJsonBoundary } from '../../lib/input-errors.js';

async function noticeSettingsResponse(db: D1Database, accountId: string) {
  const style = await readNotificationStyle(db, accountId);
  const defaultPreviews = Object.fromEntries(BOOKING_NOTICE_KINDS.map(kind => [kind, kind === 'cancelled_by_admin'
    ? renderEventNotificationText(kind, { style, eventName: '見本のイベント', startsAtJst: '2026-12-20 14:00' })
    : renderNotificationText(kind, { style, menuName: '見本のメニュー', staffName: '見本の担当者',
        startsAt: '2026-12-20 14:00', daysUntil: 1, hoursUntil: 2, holdMinutes: 30 })]));
  return { ...await readBookingNoticeSettings(db, accountId), defaultPreviews, usesApprovedRestaurantFollowup: style === 'restaurant' };
}

export function registerNoticeTemplates(booking: Hono<Env>): void {
  const path = '/api/booking/admin/notice-templates';
  booking.get(path, async c => {
    const accountId = await resolveAccountIdAdmin(c);
    if (!accountId) return c.json({ success: false, error: 'missing_account_id' }, 400);
    try {
      return c.json({ success: true, data: await noticeSettingsResponse(c.env.DB, accountId) });
    }
    catch { logger.warn('booking_notice_settings_read_failed'); return c.json({ success: false, error: 'お知らせの設定を読み込めませんでした' }, 503); }
  });
  // 予約を閲覧できる担当へ、同じ店の公開列だけを返す。下書き・実行設定は返さない。
  booking.get(`${path}/candidates`, async c => {
    const accountId = await resolveAccountIdAdmin(c);
    if (!accountId) return c.json({ success: false, error: 'missing_account_id' }, 400);
    const rows = await c.env.DB.prepare('SELECT * FROM templates WHERE line_account_id=? AND published_version>0 AND deleted_at IS NULL ORDER BY name,id').bind(accountId).all<TemplateRow>();
    const folders = await c.env.DB.prepare("SELECT id,name,color FROM folders WHERE account_id=? AND kind='template' ORDER BY display_order,name").bind(accountId).all<{ id: string; name: string; color: string | null }>();
    return c.json({ success: true, data: { templates: rows.results.map(row => ({ id: row.id, name: row.name,
      accountId, publishedVersion: row.published_version, folderId: row.folder_id, messageType: row.message_type,
      messageContent: row.message_content, messageBubbles: row.message_bubbles_json ? JSON.parse(row.message_bubbles_json) : null })), folders: folders.results } });
  });
  // 窓で選んだ段階で、公開状態とLINEの形式を検査する（設定保存前）。
  booking.post(`${path}/validate`, requirePermission(BOOKING_SETTINGS_KEY), inputJsonBoundary(), async c => {
    const accountId = await resolveAccountIdAdmin(c);
    if (!accountId) return c.json({ success: false, error: 'missing_account_id' }, 400);
    const body = await c.req.json<{ templateId?: unknown }>();
    if (typeof body.templateId !== 'string') return c.json({ success: false, error: 'テンプレートを選んでください' }, 400);
    const row = await noticeTemplate(c.env.DB, accountId, body.templateId);
    if (!row) return c.json({ success: false, error: 'この店の公開済みテンプレートを選んでください' }, 400);
    try { noticeTemplateParts(row); }
    catch (cause) { return c.json({ success: false, error: cause instanceof Error ? cause.message : 'このテンプレートは使えません' }, 400); }
    return c.json({ success: true, data: { id: row.id, name: row.name, messageType: row.message_type, messageContent: row.message_content,
      messageBubbles: row.message_bubbles_json ? JSON.parse(row.message_bubbles_json) : null } });
  });
  booking.put(path, requirePermission(BOOKING_SETTINGS_KEY), inputJsonBoundary(), async c => {
    const accountId = await resolveAccountIdAdmin(c);
    if (!accountId) return c.json({ success: false, error: 'missing_account_id' }, 400);
    const body = await c.req.json<Record<string, unknown>>();
    const templates = readNoticeTemplates(body.templates);
    if (!templates || !Number.isSafeInteger(body.expectedVersion) || Number(body.expectedVersion) < 0
      || Object.keys(body).some(key => !['templates','expectedVersion'].includes(key))) {
      return c.json({ success: false, error: 'お知らせの設定を確認してください' }, 400);
    }
    // 選択の検査エラーとDBの失敗を区別する。
    for (const id of new Set(Object.values(templates))) {
      const row = await noticeTemplate(c.env.DB, accountId, id);
      if (!row) return c.json({ success: false, error: 'この店の公開済みテンプレートを選んでください' }, 400);
      try { noticeTemplateParts(row); }
      catch (cause) { return c.json({ success: false, error: cause instanceof Error ? cause.message : 'このテンプレートは使えません' }, 400); }
    }
    try {
      if (!await saveBookingNoticeSettings(c.env.DB, accountId, Number(body.expectedVersion), templates)) {
        return c.json({ success: false, error: 'お知らせの設定が更新されています。最新の内容を読み直してください', code: 'version_conflict' }, 409);
      }
      return c.json({ success: true, data: await noticeSettingsResponse(c.env.DB, accountId) });
    } catch { logger.warn('booking_notice_settings_save_failed'); return c.json({ success: false, error: 'お知らせの設定を保存できませんでした' }, 503); }
  });
}
