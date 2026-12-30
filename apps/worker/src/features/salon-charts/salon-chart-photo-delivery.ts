import type { Context } from 'hono';
import { canAccessAllLineAccounts } from '../../services/account-access.js';
import { customerDeletionPending } from '../../services/customer-data-deletion.js';
import type { Env } from '../../worker-env.js';
import {
  SALON_CHART_VIEW_SOURCE_KIND,
  buildSalonChartViewSourceId,
  canBypassAssignedChartRestriction,
  canViewSalonCharts,
  isAssignedSalonChartStaffSelf,
  writeSalonChartRequestAudit,
} from './salon-chart-photo-access.js';

interface SalonChartPhotoDeliveryRow {
  id: string;
  photo_account_id: string;
  friend_id: string;
  chart_id: string | null;
  r2_key: string;
  filename: string;
  mime_type: string;
  uploaded_by_staff_id: string | null;
  purge_status: 'uploading' | 'active' | 'deleting' | 'purged';
  deleted_at: string | null;
  deletion_reason: string | null;
  current_account_id: string | null;
  scan_status: string | null;
  chart_account_id: string | null;
  chart_staff_id: string | null;
  chart_visibility_scope: 'all_staff' | 'assigned_and_managers' | null;
  chart_lifecycle_status: 'active' | 'archiving' | 'archived' | null;
}

function requestedAccountFromQueryOrHeader(c: Context<Env>): string | null {
  for (const key of ['accountId', 'lineAccountId', 'account_id', 'line_account_id', 'account'] as const) {
    const val = c.req.query(key)?.trim();
    if (val) return val;
  }
  const headerVal = c.req.header('X-Line-Account-Id')?.trim();
  return headerVal || null;
}

/**
 * カルテ写真のバイト列を認証・認可・状態確認のうえで配信する。
 * 引き継ぎ後の友だちは現在の所属店舗を基準に閲覧認可と監査を行い、引き継ぎ前の店舗スタッフには返さない。
 */
export async function deliverSalonChartPhotoContent(c: Context<Env>): Promise<Response> {
  const db = c.env.DB;
  const staff = c.get('staff');
  const photoId = (c.req.param('photoId') ?? '').trim();
  if (!photoId) {
    return c.json({ success: false, error: '写真が見つかりません' }, 404);
  }

  const row = await db.prepare(
    `SELECT
       p.id,
       p.line_account_id AS photo_account_id,
       p.friend_id,
       p.chart_id,
       p.r2_key,
       p.filename,
       p.mime_type,
       p.uploaded_by_staff_id,
       p.purge_status,
       p.deleted_at,
       p.deletion_reason,
       f.line_account_id AS current_account_id,
       s.status AS scan_status,
       c.line_account_id AS chart_account_id,
       c.staff_id AS chart_staff_id,
       c.visibility_scope AS chart_visibility_scope,
       c.lifecycle_status AS chart_lifecycle_status
      FROM salon_visit_chart_photos p
      LEFT JOIN friends f ON f.id = p.friend_id
      LEFT JOIN media_file_scans s ON s.id = p.scan_id
      LEFT JOIN salon_visit_charts c ON c.id = p.chart_id
     WHERE p.id = ?1`,
  ).bind(photoId).first<SalonChartPhotoDeliveryRow>();

  if (!row || !row.current_account_id) {
    return c.json({ success: false, error: '写真が見つかりません' }, 404);
  }

  const currentAccountId = row.current_account_id;
  const requestedAccountId = requestedAccountFromQueryOrHeader(c);
  if (
    !await canAccessAllLineAccounts(db, staff, [currentAccountId])
    || (requestedAccountId !== null && requestedAccountId !== currentAccountId)
  ) {
    return c.json({ success: false, error: '写真が見つかりません' }, 404);
  }

  if (!staff || !canViewSalonCharts(staff)) {
    await writeSalonChartRequestAudit(c, {
      lineAccountId: currentAccountId,
      action: 'salon_chart_photo.view',
      targetKind: 'salon_chart_photo',
      targetId: row.id,
      result: 'denied',
      friendId: row.friend_id,
      after: {
        friendId: row.friend_id,
        ...(row.chart_id ? { chartId: row.chart_id } : {}),
        photoId: row.id,
      },
    });
    return c.json({ success: false, error: 'この操作を実行する権限がありません' }, 403);
  }

  if (row.chart_id === null) {
    if (!row.uploaded_by_staff_id || row.uploaded_by_staff_id !== staff.id) {
      await writeSalonChartRequestAudit(c, {
        lineAccountId: currentAccountId,
        action: 'salon_chart_photo.view',
        targetKind: 'salon_chart_photo',
        targetId: row.id,
        result: 'denied',
        friendId: row.friend_id,
        after: {
          friendId: row.friend_id,
          photoId: row.id,
        },
      });
      return c.json({
        success: false,
        code: 'photo_draft_forbidden',
        error: 'アップロードした担当者本人のみ確認できます',
      }, 403);
    }
  } else {
    if (!row.chart_lifecycle_status) {
      return c.json({ success: false, error: '写真が見つかりません' }, 404);
    }
    if (row.chart_visibility_scope === 'assigned_and_managers') {
      const allowedByManagerOrHq = canBypassAssignedChartRestriction(staff);
      const allowedByAssignedSelf = !allowedByManagerOrHq
        && row.chart_account_id === currentAccountId
        && await isAssignedSalonChartStaffSelf(db, row.chart_staff_id, currentAccountId, staff.id);
      if (!allowedByManagerOrHq && !allowedByAssignedSelf) {
        await writeSalonChartRequestAudit(c, {
          lineAccountId: currentAccountId,
          action: 'salon_chart_photo.view',
          targetKind: 'salon_chart_photo',
          targetId: row.id,
          result: 'denied',
          friendId: row.friend_id,
          after: {
            friendId: row.friend_id,
            chartId: row.chart_id,
            photoId: row.id,
          },
        });
        return c.json({
          success: false,
          code: 'chart_restricted',
          error: 'この日のカルテは担当スタッフとオーナー・管理者のみ閲覧できます',
        }, 403);
      }
    }
  }

  if (await customerDeletionPending(db, row.friend_id)) {
    return c.json({
      success: false,
      code: 'friend_deleting',
      error: 'この友だちのデータは削除中です',
    }, 409);
  }

  if (row.chart_id === null && row.photo_account_id !== currentAccountId) {
    return c.json({
      success: false,
      code: 'photo_removed',
      error: '引き継ぎ前の未添付下書き写真は利用できません',
    }, 410);
  }

  if (row.chart_lifecycle_status === 'archiving' || row.chart_lifecycle_status === 'archived') {
    return c.json({
      success: false,
      code: 'chart_archived',
      error: 'このカルテは保管されました',
    }, 410);
  }

  if (row.purge_status === 'uploading') {
    return c.json({
      success: false,
      code: 'photo_uploading',
      error: '写真をアップロード中です',
    }, 409);
  }

  if (
    row.purge_status === 'purged'
    || row.deleted_at !== null
    || (
      row.purge_status === 'deleting'
      && (
        row.deletion_reason === 'removed'
        || row.deletion_reason === 'chart_archived'
        || row.deletion_reason === 'abandoned'
        || row.deletion_reason === 'upload_expired'
      )
    )
  ) {
    return c.json({
      success: false,
      code: 'photo_removed',
      error: 'この写真は削除されました',
    }, 410);
  }

  if (row.purge_status !== 'active') {
    return c.json({
      success: false,
      code: 'photo_deleting',
      error: 'この写真は削除処理中です',
    }, 409);
  }

  if (row.scan_status === 'quarantined') {
    return c.json({
      success: false,
      code: 'file_scan_blocked',
      error: '安全を確認できなかったため開けません',
    }, 409);
  }

  if (row.scan_status === 'rejected') {
    return c.json({
      success: false,
      code: 'file_scan_blocked',
      error: '安全を確認できませんでした。別のファイルを選んでください',
    }, 409);
  }

  if (row.scan_status !== 'clean') {
    return c.json({
      success: false,
      code: 'file_scan_pending',
      error: '写真の安全を検査中です',
    }, 409);
  }

  const object = await c.env.IMAGES.get(row.r2_key);
  if (!object) {
    return c.json({ success: false, error: '写真が見つかりません' }, 404);
  }

  const sourceId = await buildSalonChartViewSourceId(currentAccountId, staff.id, 'photo', row.id);
  await writeSalonChartRequestAudit(c, {
    lineAccountId: currentAccountId,
    sourceKind: SALON_CHART_VIEW_SOURCE_KIND,
    sourceId,
    action: 'salon_chart_photo.view',
    targetKind: 'salon_chart_photo',
    targetId: row.id,
    result: 'success',
    friendId: row.friend_id,
    after: {
      friendId: row.friend_id,
      chartId: row.chart_id,
      photoId: row.id,
    },
  });

  return new Response(object.body, {
    status: 200,
    headers: {
      'Content-Type': row.mime_type,
      'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(row.filename)}`,
      'Cache-Control': 'private, no-store',
      'Content-Security-Policy': "sandbox; default-src 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    },
  });
}
