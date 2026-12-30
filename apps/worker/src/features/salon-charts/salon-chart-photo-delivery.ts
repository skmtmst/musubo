import type { Context } from 'hono';
import type { AuthenticatedStaff } from '../../middleware/auth/principal/auth.js';
import { canAccessAllLineAccounts } from '../../services/account-access.js';
import type { Env } from '../../worker-env.js';
import {
  SALON_CHART_VIEW_SOURCE_KIND,
  buildSalonChartViewSourceId,
  canBypassAssignedChartRestriction,
  canViewSalonCharts,
  isAssignedSalonChartStaffSelf,
  writeSalonChartRequestAudit,
} from './salon-chart-photo-access.js';
import {
  guardAuthorizedStoreBeforeRespond,
  readSalonScopeJsonPayload,
  validateRequestedSalonAccountScope,
  verifyFriendInAuthorizedStore,
} from './salon-chart-scope.js';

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
  current_tenant_id: string | null;
  is_deleting_friend: number;
  scan_status: string | null;
  chart_account_id: string | null;
  chart_staff_id: string | null;
  chart_visibility_scope: 'all_staff' | 'assigned_and_managers' | null;
  chart_lifecycle_status: 'active' | 'archiving' | 'archived' | null;
}

const PHOTO_NOT_FOUND_MESSAGE = '写真が見つかりません';

async function loadPhotoDeliverySnapshot(
  db: D1Database,
  photoId: string,
): Promise<SalonChartPhotoDeliveryRow | null> {
  return db.prepare(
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
       la.tenant_id AS current_tenant_id,
       CASE
         WHEN EXISTS (
           SELECT 1 FROM operation_audit oa1
            WHERE oa1.id = 'customer-delete:friend_data:' || p.friend_id
              AND oa1.action <> 'deleted'
         )
         OR EXISTS (
           SELECT 1 FROM operation_audit oa2
            WHERE oa2.target_kind = 'customer_deletion'
              AND oa2.friend_id = p.friend_id
              AND oa2.action <> 'deleted'
         )
         THEN 1 ELSE 0
       END AS is_deleting_friend,
       s.status AS scan_status,
       c.line_account_id AS chart_account_id,
       c.staff_id AS chart_staff_id,
       c.visibility_scope AS chart_visibility_scope,
       c.lifecycle_status AS chart_lifecycle_status
      FROM salon_visit_chart_photos p
      LEFT JOIN friends f ON f.id = p.friend_id
      LEFT JOIN line_accounts la ON la.id = f.line_account_id
      LEFT JOIN media_file_scans s ON s.id = p.scan_id
      LEFT JOIN salon_visit_charts c ON c.id = p.chart_id
     WHERE p.id = ?1`,
  ).bind(photoId).first<SalonChartPhotoDeliveryRow>();
}

async function evaluatePhotoDeliveryGate(
  c: Context<Env>,
  db: D1Database,
  staff: AuthenticatedStaff,
  snapshot: SalonChartPhotoDeliveryRow | null,
  authorizedAccountId: string,
): Promise<{ ok: true; row: SalonChartPhotoDeliveryRow } | { ok: false; response: Response }> {
  if (!snapshot || !snapshot.current_account_id || snapshot.current_account_id !== authorizedAccountId) {
    return { ok: false, response: c.json({ success: false, error: PHOTO_NOT_FOUND_MESSAGE }, 404) };
  }

  if (snapshot.chart_id === null) {
    if (!snapshot.uploaded_by_staff_id || snapshot.uploaded_by_staff_id !== staff.id) {
      const preDenyGuard = await guardAuthorizedStoreBeforeRespond(
        c,
        db,
        snapshot.friend_id,
        authorizedAccountId,
        PHOTO_NOT_FOUND_MESSAGE,
      );
      if (preDenyGuard) return { ok: false, response: preDenyGuard };
      await writeSalonChartRequestAudit(c, {
        lineAccountId: authorizedAccountId,
        action: 'salon_chart_photo.view',
        targetKind: 'salon_chart_photo',
        targetId: snapshot.id,
        result: 'denied',
        friendId: snapshot.friend_id,
        after: {
          friendId: snapshot.friend_id,
          photoId: snapshot.id,
        },
      });
      if (await verifyFriendInAuthorizedStore(db, snapshot.friend_id, authorizedAccountId) === 'moved') {
        return { ok: false, response: c.json({ success: false, error: PHOTO_NOT_FOUND_MESSAGE }, 404) };
      }
      return {
        ok: false,
        response: c.json({
          success: false,
          code: 'photo_draft_forbidden',
          error: 'アップロードした担当者本人のみ確認できます',
        }, 403),
      };
    }
  } else {
    if (!snapshot.chart_lifecycle_status) {
      return { ok: false, response: c.json({ success: false, error: PHOTO_NOT_FOUND_MESSAGE }, 404) };
    }
    if (snapshot.chart_visibility_scope === 'assigned_and_managers') {
      const allowedByManagerOrHq = canBypassAssignedChartRestriction(staff);
      const allowedByAssignedSelf = !allowedByManagerOrHq
        && snapshot.chart_account_id === authorizedAccountId
        && await isAssignedSalonChartStaffSelf(
          db,
          snapshot.chart_staff_id,
          authorizedAccountId,
          staff.id,
          snapshot.friend_id,
        );
      if (!allowedByManagerOrHq && !allowedByAssignedSelf) {
        const preDenyGuard = await guardAuthorizedStoreBeforeRespond(
          c,
          db,
          snapshot.friend_id,
          authorizedAccountId,
          PHOTO_NOT_FOUND_MESSAGE,
        );
        if (preDenyGuard) return { ok: false, response: preDenyGuard };
        await writeSalonChartRequestAudit(c, {
          lineAccountId: authorizedAccountId,
          action: 'salon_chart_photo.view',
          targetKind: 'salon_chart_photo',
          targetId: snapshot.id,
          result: 'denied',
          friendId: snapshot.friend_id,
          after: {
            friendId: snapshot.friend_id,
            chartId: snapshot.chart_id,
            photoId: snapshot.id,
          },
        });
        if (await verifyFriendInAuthorizedStore(db, snapshot.friend_id, authorizedAccountId) === 'moved') {
          return { ok: false, response: c.json({ success: false, error: PHOTO_NOT_FOUND_MESSAGE }, 404) };
        }
        return {
          ok: false,
          response: c.json({
            success: false,
            code: 'chart_restricted',
            error: 'この日のカルテは担当スタッフとオーナー・管理者のみ閲覧できます',
          }, 403),
        };
      }
    }
  }

  if (Number(snapshot.is_deleting_friend) === 1) {
    return {
      ok: false,
      response: c.json({
        success: false,
        code: 'friend_deleting',
        error: 'この友だちのデータは削除中です',
      }, 409),
    };
  }

  if (snapshot.chart_id === null && snapshot.photo_account_id !== authorizedAccountId) {
    return {
      ok: false,
      response: c.json({
        success: false,
        code: 'photo_removed',
        error: '引き継ぎ前の未添付下書き写真は利用できません',
      }, 410),
    };
  }

  if (snapshot.chart_lifecycle_status === 'archiving' || snapshot.chart_lifecycle_status === 'archived') {
    return {
      ok: false,
      response: c.json({
        success: false,
        code: 'chart_archived',
        error: 'このカルテは保管されました',
      }, 410),
    };
  }

  if (snapshot.purge_status === 'uploading') {
    return {
      ok: false,
      response: c.json({
        success: false,
        code: 'photo_uploading',
        error: '写真をアップロード中です',
      }, 409),
    };
  }

  if (
    snapshot.purge_status === 'purged'
    || snapshot.deleted_at !== null
    || (
      snapshot.purge_status === 'deleting'
      && (
        snapshot.deletion_reason === 'removed'
        || snapshot.deletion_reason === 'chart_archived'
        || snapshot.deletion_reason === 'abandoned'
        || snapshot.deletion_reason === 'upload_expired'
      )
    )
  ) {
    return {
      ok: false,
      response: c.json({
        success: false,
        code: 'photo_removed',
        error: 'この写真は削除されました',
      }, 410),
    };
  }

  if (snapshot.purge_status !== 'active') {
    return {
      ok: false,
      response: c.json({
        success: false,
        code: 'photo_deleting',
        error: 'この写真は削除処理中です',
      }, 409),
    };
  }

  if (snapshot.scan_status === 'quarantined') {
    return {
      ok: false,
      response: c.json({
        success: false,
        code: 'file_scan_blocked',
        error: '安全を確認できなかったため開けません',
      }, 409),
    };
  }

  if (snapshot.scan_status === 'rejected') {
    return {
      ok: false,
      response: c.json({
        success: false,
        code: 'file_scan_blocked',
        error: '安全を確認できませんでした。別のファイルを選んでください',
      }, 409),
    };
  }

  if (snapshot.scan_status !== 'clean') {
    return {
      ok: false,
      response: c.json({
        success: false,
        code: 'file_scan_pending',
        error: '写真の安全を検査中です',
      }, 409),
    };
  }

  return { ok: true, row: snapshot };
}

function discardR2Body(object: R2ObjectBody | null | undefined): void {
  try {
    void object?.body?.cancel?.().catch(() => {});
  } catch {
    // ストリーム破棄の例外は無視して安全に応答を終える。
  }
}

/**
 * カルテ写真のバイト列を認証・認可・状態確認のうえで配信する。
 * R2 から読む直前と応答を返す直前の両方でも現在の所属店舗・非削除・公開範囲を再確認し、
 * 引き継ぎや削除の競合で中身や旧店監査を漏らさない。
 */
export async function deliverSalonChartPhotoContent(c: Context<Env>): Promise<Response> {
  const db = c.env.DB;
  const staff = c.get('staff');
  const photoId = (c.req.param('photoId') ?? '').trim();
  if (!photoId) {
    return c.json({ success: false, error: PHOTO_NOT_FOUND_MESSAGE }, 404);
  }

  const payloadResult = await readSalonScopeJsonPayload(c);
  if (!payloadResult.ok) return payloadResult.response;

  const initialRow = await loadPhotoDeliverySnapshot(db, photoId);
  if (!initialRow || !initialRow.current_account_id) {
    return c.json({ success: false, error: PHOTO_NOT_FOUND_MESSAGE }, 404);
  }

  const currentAccountId = initialRow.current_account_id;
  if (!await canAccessAllLineAccounts(db, staff, [currentAccountId])) {
    return c.json({ success: false, error: PHOTO_NOT_FOUND_MESSAGE }, 404);
  }

  const specCheck = await validateRequestedSalonAccountScope(
    c,
    db,
    initialRow.friend_id,
    currentAccountId,
    initialRow.current_tenant_id,
    {
      body: payloadResult.value.body,
      rawJsonText: payloadResult.value.rawJsonText,
      previousStoreError: '引き継ぎ前の店舗の指定では写真を取得できません',
      notFoundError: PHOTO_NOT_FOUND_MESSAGE,
    },
  );
  if (!specCheck.ok) return specCheck.response;

  if (!staff || !canViewSalonCharts(staff)) {
    const preDenyGuard = await guardAuthorizedStoreBeforeRespond(
      c,
      db,
      initialRow.friend_id,
      currentAccountId,
      PHOTO_NOT_FOUND_MESSAGE,
    );
    if (preDenyGuard) return preDenyGuard;
    await writeSalonChartRequestAudit(c, {
      lineAccountId: currentAccountId,
      action: 'salon_chart_photo.view',
      targetKind: 'salon_chart_photo',
      targetId: initialRow.id,
      result: 'denied',
      friendId: initialRow.friend_id,
      after: {
        friendId: initialRow.friend_id,
        ...(initialRow.chart_id ? { chartId: initialRow.chart_id } : {}),
        photoId: initialRow.id,
      },
    });
    if (await verifyFriendInAuthorizedStore(db, initialRow.friend_id, currentAccountId) === 'moved') {
      return c.json({ success: false, error: PHOTO_NOT_FOUND_MESSAGE }, 404);
    }
    return c.json({ success: false, error: 'この操作を実行する権限がありません' }, 403);
  }

  const firstGate = await evaluatePhotoDeliveryGate(c, db, staff, initialRow, currentAccountId);
  if (!firstGate.ok) return firstGate.response;

  // R2 から本体を読む直前に、現在の所属店舗・削除状態・写真と親カルテの状態をもう一度確かめる。
  const preR2Snapshot = await loadPhotoDeliverySnapshot(db, photoId);
  const preR2Gate = await evaluatePhotoDeliveryGate(c, db, staff, preR2Snapshot, currentAccountId);
  if (!preR2Gate.ok) return preR2Gate.response;

  const object = await c.env.IMAGES.get(preR2Gate.row.r2_key);
  if (!object) {
    return c.json({ success: false, error: PHOTO_NOT_FOUND_MESSAGE }, 404);
  }

  // R2 読取完了後・監査と応答返却の直前にもう一度確かめ、移動・削除・保管・限定化が起きていれば本体を破棄する。
  const postR2Snapshot = await loadPhotoDeliverySnapshot(db, photoId);
  const postR2Gate = await evaluatePhotoDeliveryGate(c, db, staff, postR2Snapshot, currentAccountId);
  if (!postR2Gate.ok) {
    discardR2Body(object);
    return postR2Gate.response;
  }
  const confirmedRow = postR2Gate.row;

  const sourceId = await buildSalonChartViewSourceId(currentAccountId, staff.id, 'photo', confirmedRow.id);
  await writeSalonChartRequestAudit(c, {
    lineAccountId: currentAccountId,
    sourceKind: SALON_CHART_VIEW_SOURCE_KIND,
    sourceId,
    action: 'salon_chart_photo.view',
    targetKind: 'salon_chart_photo',
    targetId: confirmedRow.id,
    result: 'success',
    friendId: confirmedRow.friend_id,
    after: {
      friendId: confirmedRow.friend_id,
      chartId: confirmedRow.chart_id,
      photoId: confirmedRow.id,
    },
  });

  const finalGuard = await guardAuthorizedStoreBeforeRespond(
    c,
    db,
    confirmedRow.friend_id,
    currentAccountId,
    PHOTO_NOT_FOUND_MESSAGE,
  );
  if (finalGuard) {
    discardR2Body(object);
    return finalGuard;
  }

  return new Response(object.body, {
    status: 200,
    headers: {
      'Content-Type': confirmedRow.mime_type,
      'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(confirmedRow.filename)}`,
      'Cache-Control': 'private, no-store',
      'Content-Security-Policy': "sandbox; default-src 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    },
  });
}
