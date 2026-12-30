import type { Context } from 'hono';
import type { AuthenticatedStaff } from '../../middleware/auth/principal/auth.js';
import { customerDeletionPending } from '../../services/customer-data-deletion.js';
import type { Env } from '../../worker-env.js';
import { loadSalonChartNotesForFriend } from './salon-chart-note.js';
import {
  SALON_CHART_VIEW_SOURCE_KIND,
  buildSalonChartViewSourceId,
  canBypassAssignedChartRestriction,
  canEditSalonCharts,
  canViewSalonCharts,
  isAssignedSalonChartStaffSelf,
  writeSalonChartRequestAudit,
} from './salon-chart-photo-access.js';
import {
  SALON_CHART_DEFAULT_LIMIT,
  SALON_CHART_MAX_LIMIT,
  canArchiveSalonCharts,
  decodeSalonChartCursor,
  encodeSalonChartCursor,
  formatPreviousStoreLabel,
  friendInAuthorizedStoreWhereSql,
  guardAuthorizedStoreBeforeRespond,
  hydrateSalonChartDetail,
  loadBookingSummaryForFriend,
  loadSalonChartRowById,
  readSalonScopeJsonPayload,
  resolveSalonFriendScope,
  verifyFriendInAuthorizedStore,
  type DbSalonChartRow,
} from './salon-chart-shared.js';
import type {
  SalonChartBookingSummary,
  SalonChartDetailItem,
  SalonChartListItem,
  SalonChartOverviewResponse,
  SalonChartSelectionState,
  SalonChartStaffOption,
  SalonChartVisibilityScope,
} from './salon-chart-types.js';

interface DbSalonChartListRow {
  id: string;
  chart_rowid: number;
  line_account_id: string;
  friend_id: string;
  booking_id: string | null;
  staff_id: string | null;
  visit_date: string;
  visit_time_label: string | null;
  menu_summary: string;
  visibility_scope: SalonChartVisibilityScope;
  treatment_preview: string;
  has_caution_note: number;
  lock_version: number;
  created_at: string;
  updated_at: string;
  account_name: string | null;
  staff_name: string | null;
}

const RESTRICTED_CHART_MESSAGE = 'この日のカルテは担当スタッフとオーナー・管理者のみ閲覧できます';

function parseListQueryNumber(
  raw: string | undefined,
  options: { min: number; max?: number; fallback: number },
): { ok: true; value: number } | { ok: false } {
  if (raw === undefined || raw.trim() === '') {
    return { ok: true, value: options.fallback };
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return { ok: false };
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < options.min) return { ok: false };
  if (options.max !== undefined && parsed > options.max) return { ok: false };
  return { ok: true, value: parsed };
}

function canStaffReadChartRow(
  staff: AuthenticatedStaff,
  chartAccountId: string,
  chartStaffId: string | null,
  visibilityScope: SalonChartVisibilityScope,
  currentAccountId: string,
  myActiveStaffIds: ReadonlySet<string>,
): boolean {
  if (visibilityScope === 'all_staff') return true;
  if (canBypassAssignedChartRestriction(staff)) return true;
  return (
    chartAccountId === currentAccountId
    && chartStaffId !== null
    && myActiveStaffIds.has(chartStaffId)
  );
}

const LIST_SELECT_COLUMNS = `
  c.id,
  c.rowid AS chart_rowid,
  c.line_account_id,
  c.friend_id,
  c.booking_id,
  c.staff_id,
  c.visit_date,
  c.visit_time_label,
  c.menu_summary,
  c.visibility_scope,
  substr(c.treatment_summary, 1, 140) AS treatment_preview,
  CASE WHEN length(trim(c.caution_note)) > 0 THEN 1 ELSE 0 END AS has_caution_note,
  c.lock_version,
  c.created_at,
  c.updated_at,
  la.name AS account_name,
  COALESCE(NULLIF(trim(s.display_name), ''), s.name) AS staff_name
`;

const LIST_FROM_JOINS = `
  FROM salon_visit_charts c
  LEFT JOIN line_accounts la ON la.id = c.line_account_id
  LEFT JOIN staff s ON s.id = c.staff_id
`;

async function queryActiveChartPage(
  db: D1Database,
  friendId: string,
  currentAccountId: string,
  fetchCount: number,
  cursor: { v: string; c: string; a: string; r: number } | null,
): Promise<DbSalonChartListRow[]> {
  if (!cursor) {
    const res = await db.prepare(
      `SELECT ${LIST_SELECT_COLUMNS}
         ${LIST_FROM_JOINS}
        WHERE c.friend_id = ?1
          AND c.lifecycle_status = 'active'
          AND ${friendInAuthorizedStoreWhereSql('?1', '?2')}
        ORDER BY c.visit_date DESC, c.created_at DESC, c.line_account_id ASC, c.rowid ASC
        LIMIT ?3`,
    ).bind(friendId, currentAccountId, fetchCount).all<DbSalonChartListRow>();
    return res.results ?? [];
  }

  // idx_salon_visit_charts_friend_date(friend_id, visit_date DESC, created_at DESC, line_account_id) の
  // 全列と暗黙の rowid に直接シークする4分岐の複合問い合わせ。各分岐にも現在の所属店舗一致と非削除条件を入れ、
  // 同一日時・同一作成時刻が大量に並んでも全体の件数に比例せず要求ページの件数分だけを索引順に取り出す。
  const storeGuard = friendInAuthorizedStoreWhereSql('?1', '?7');
  const res = await db.prepare(
    `SELECT * FROM (
       SELECT ${LIST_SELECT_COLUMNS}
         ${LIST_FROM_JOINS}
        WHERE c.friend_id = ?1
          AND c.lifecycle_status = 'active'
          AND ${storeGuard}
          AND c.visit_date = ?2
          AND c.created_at = ?3
          AND c.line_account_id = ?4
          AND c.rowid > ?5
        ORDER BY c.rowid ASC
        LIMIT ?6
     )
     UNION ALL
     SELECT * FROM (
       SELECT ${LIST_SELECT_COLUMNS}
         ${LIST_FROM_JOINS}
        WHERE c.friend_id = ?1
          AND c.lifecycle_status = 'active'
          AND ${storeGuard}
          AND c.visit_date = ?2
          AND c.created_at = ?3
          AND c.line_account_id > ?4
        ORDER BY c.line_account_id ASC, c.rowid ASC
        LIMIT ?6
     )
     UNION ALL
     SELECT * FROM (
       SELECT ${LIST_SELECT_COLUMNS}
         ${LIST_FROM_JOINS}
        WHERE c.friend_id = ?1
          AND c.lifecycle_status = 'active'
          AND ${storeGuard}
          AND c.visit_date = ?2
          AND c.created_at < ?3
        ORDER BY c.created_at DESC, c.line_account_id ASC, c.rowid ASC
        LIMIT ?6
     )
     UNION ALL
     SELECT * FROM (
       SELECT ${LIST_SELECT_COLUMNS}
         ${LIST_FROM_JOINS}
        WHERE c.friend_id = ?1
          AND c.lifecycle_status = 'active'
          AND ${storeGuard}
          AND c.visit_date < ?2
        ORDER BY c.visit_date DESC, c.created_at DESC, c.line_account_id ASC, c.rowid ASC
        LIMIT ?6
     )
     LIMIT ?6`,
  ).bind(
    friendId,
    cursor.v,
    cursor.c,
    cursor.a,
    cursor.r,
    fetchCount,
    currentAccountId,
  ).all<DbSalonChartListRow>();
  return res.results ?? [];
}

async function queryActivePhotoCounts(
  db: D1Database,
  friendId: string,
  currentAccountId: string,
  readableChartIds: readonly string[],
): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  if (readableChartIds.length === 0) return counts;
  const placeholders = readableChartIds.map((_, idx) => `?${idx + 3}`).join(', ');
  const res = await db.prepare(
    `SELECT chart_id, COUNT(*) AS cnt
       FROM salon_visit_chart_photos
      WHERE friend_id = ?1
        AND ${friendInAuthorizedStoreWhereSql('?1', '?2')}
        AND chart_id IN (${placeholders})
        AND purge_status = 'active'
        AND deleted_at IS NULL
      GROUP BY chart_id`,
  ).bind(friendId, currentAccountId, ...readableChartIds).all<{ chart_id: string; cnt: number }>();
  for (const row of res.results ?? []) {
    if (row.chart_id) counts.set(row.chart_id, Number(row.cnt));
  }
  return counts;
}

/**
 * 友だちのカルテ画面に必要な一式（毎回の注意・前の店の注意・履歴一覧・選択中1件・担当選択肢）を返す。
 * 引き継ぎ後の友だちは現在の店舗を基準に認可・監査を行い、前の店舗の記録も読み取り専用で返す。
 */
export async function listFriendSalonCharts(c: Context<Env>): Promise<Response> {
  c.header('Cache-Control', 'private, no-store');
  const db = c.env.DB;
  const staff = c.get('staff');

  const payloadResult = await readSalonScopeJsonPayload(c);
  if (!payloadResult.ok) return payloadResult.response;

  const scopeResult = await resolveSalonFriendScope(c, {
    body: payloadResult.value.body,
    rawJsonText: payloadResult.value.rawJsonText,
  });
  if (!scopeResult.ok) return scopeResult.response;
  const { friendId, currentAccountId, currentAccountName } = scopeResult.scope;

  if (!staff || !canViewSalonCharts(staff)) {
    const preDenyGuard = await guardAuthorizedStoreBeforeRespond(c, db, friendId, currentAccountId);
    if (preDenyGuard) return preDenyGuard;
    await writeSalonChartRequestAudit(c, {
      lineAccountId: currentAccountId,
      action: 'salon_chart.view',
      targetKind: 'salon_visit_chart',
      targetId: null,
      result: 'denied',
      friendId,
      after: { friendId },
    });
    if (await verifyFriendInAuthorizedStore(db, friendId, currentAccountId) === 'moved') {
      return c.json({ success: false, error: '友だちが見つかりません' }, 404);
    }
    return c.json({ success: false, error: 'この操作を実行する権限がありません' }, 403);
  }

  if (await customerDeletionPending(db, friendId)) {
    return c.json({
      success: false,
      code: 'friend_deleting',
      error: 'この友だちのデータは削除中です',
    }, 409);
  }

  const parsedLimit = parseListQueryNumber(c.req.query('limit'), {
    min: 1,
    max: SALON_CHART_MAX_LIMIT,
    fallback: SALON_CHART_DEFAULT_LIMIT,
  });
  if (!parsedLimit.ok) {
    return c.json({
      success: false,
      code: 'invalid_limit',
      error: `取得件数は1〜${SALON_CHART_MAX_LIMIT}件で指定してください`,
    }, 400);
  }

  if (c.req.query('offset') !== undefined) {
    return c.json({
      success: false,
      code: 'offset_not_supported',
      error: 'ページの取得には nextCursor を指定してください',
    }, 400);
  }

  const rawCursor = c.req.query('cursor')?.trim() ?? '';
  const decodedCursor = rawCursor ? decodeSalonChartCursor(rawCursor) : null;
  if (rawCursor && !decodedCursor) {
    return c.json({
      success: false,
      code: 'invalid_cursor',
      error: 'ページの指定が正しくありません',
    }, 400);
  }

  const limit = parsedLimit.value;
  const canEdit = canEditSalonCharts(staff);
  const canArchive = canArchiveSalonCharts(staff);
  const canBypass = canBypassAssignedChartRestriction(staff);

  const [notesData, staffRowsResult, fetchedChartRows] = await Promise.all([
    loadSalonChartNotesForFriend(db, friendId, currentAccountId, canEdit),
    db.prepare(
      `SELECT s.id, s.name, s.display_name, s.staff_member_id
         FROM staff s
        WHERE s.line_account_id = ?1
          AND s.deleted_at IS NULL
          AND s.is_active = 1
          AND ${friendInAuthorizedStoreWhereSql('?2', '?1')}
        ORDER BY s.sort_order ASC, s.created_at ASC, s.id ASC`,
    ).bind(currentAccountId, friendId).all<{
      id: string;
      name: string;
      display_name: string;
      staff_member_id: string | null;
    }>(),
    queryActiveChartPage(db, friendId, currentAccountId, limit + 1, decodedCursor),
  ]);

  const myActiveStaffIds = new Set<string>();
  const staffOptions: SalonChartStaffOption[] = (staffRowsResult.results ?? []).map((row) => {
    const isSelf = Boolean(row.staff_member_id && row.staff_member_id === staff.id);
    if (isSelf) myActiveStaffIds.add(row.id);
    return {
      id: row.id,
      displayName: row.display_name.trim() || row.name,
      isSelf,
    };
  });

  const hasMore = fetchedChartRows.length > limit;
  const pageRows = hasMore ? fetchedChartRows.slice(0, limit) : fetchedChartRows;
  const lastRow = pageRows.length > 0 ? pageRows[pageRows.length - 1]! : null;
  const nextCursor = hasMore && lastRow
    ? encodeSalonChartCursor({
        v: lastRow.visit_date,
        c: lastRow.created_at,
        a: lastRow.line_account_id,
        r: Number(lastRow.chart_rowid),
      })
    : null;

  const readableIds = pageRows
    .filter((row) => canStaffReadChartRow(
      staff,
      row.line_account_id,
      row.staff_id,
      row.visibility_scope,
      currentAccountId,
      myActiveStaffIds,
    ))
    .map((row) => row.id);
  const photoCountByChartId = await queryActivePhotoCounts(db, friendId, currentAccountId, readableIds);

  const items: SalonChartListItem[] = pageRows.map((row) => {
    const isFromPreviousStore = row.line_account_id !== currentAccountId;
    const previousStore = isFromPreviousStore ? formatPreviousStoreLabel(row.account_name) : null;
    const readable = canStaffReadChartRow(
      staff,
      row.line_account_id,
      row.staff_id,
      row.visibility_scope,
      currentAccountId,
      myActiveStaffIds,
    );
    if (!readable) {
      return {
        id: row.id,
        friendId: row.friend_id,
        lineAccountId: row.line_account_id,
        isFromPreviousStore,
        previousStoreName: previousStore?.name ?? null,
        previousStoreLabel: previousStore?.label ?? null,
        visitDate: row.visit_date,
        visitTimeLabel: null,
        staffId: row.staff_id,
        staffName: row.staff_name,
        bookingId: null,
        menuSummary: null,
        treatmentPreview: null,
        visibilityScope: 'assigned_and_managers',
        photoCount: null,
        hasCautionNote: null,
        restricted: true,
        canEdit: false,
        canArchive: false,
        lockVersion: null,
        createdAt: null,
        updatedAt: null,
      };
    }

    return {
      id: row.id,
      friendId: row.friend_id,
      lineAccountId: row.line_account_id,
      isFromPreviousStore,
      previousStoreName: previousStore?.name ?? null,
      previousStoreLabel: previousStore?.label ?? null,
      visitDate: row.visit_date,
      visitTimeLabel: row.visit_time_label,
      staffId: row.staff_id,
      staffName: row.staff_name,
      bookingId: row.booking_id,
      menuSummary: row.menu_summary,
      treatmentPreview: row.treatment_preview,
      visibilityScope: row.visibility_scope,
      photoCount: photoCountByChartId.get(row.id) ?? 0,
      hasCautionNote: Boolean(row.has_caution_note),
      restricted: false,
      canEdit: !isFromPreviousStore && canEdit,
      canArchive,
      lockVersion: Number(row.lock_version),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  });

  const requestedChartId = c.req.query('chartId')?.trim() || null;
  const requestedBookingId = c.req.query('bookingId')?.trim() || null;
  const isInitialLoad = !decodedCursor;

  let selectedChart: SalonChartDetailItem | null = null;
  let requestedBooking: SalonChartBookingSummary | null = null;
  let restricted = false;
  let selection: SalonChartSelectionState = {
    status: 'empty',
    chartId: null,
    bookingId: null,
    message: null,
  };

  if (requestedChartId) {
    const targetRow = await loadSalonChartRowById(db, friendId, requestedChartId, currentAccountId);
    if (!targetRow) {
      selection = {
        status: 'not_found',
        chartId: requestedChartId,
        bookingId: null,
        message: '指定されたカルテが見つかりません',
      };
    } else if (
      !canStaffReadChartRow(
        staff,
        targetRow.line_account_id,
        targetRow.staff_id,
        targetRow.visibility_scope,
        currentAccountId,
        myActiveStaffIds,
      )
    ) {
      const preDenyGuard = await guardAuthorizedStoreBeforeRespond(c, db, friendId, currentAccountId);
      if (preDenyGuard) return preDenyGuard;
      restricted = true;
      selection = {
        status: 'restricted',
        chartId: targetRow.id,
        bookingId: null,
        message: RESTRICTED_CHART_MESSAGE,
      };
      await writeSalonChartRequestAudit(c, {
        lineAccountId: currentAccountId,
        action: 'salon_chart.view',
        targetKind: 'salon_visit_chart',
        targetId: targetRow.id,
        result: 'denied',
        friendId,
        after: { friendId, chartId: targetRow.id },
      });
      if (await verifyFriendInAuthorizedStore(db, friendId, currentAccountId) === 'moved') {
        return c.json({ success: false, error: '友だちが見つかりません' }, 404);
      }
    } else if (targetRow.lifecycle_status !== 'active') {
      selection = {
        status: 'archived',
        chartId: targetRow.id,
        bookingId: null,
        message: 'このカルテは保管されました',
      };
    } else {
      selectedChart = await hydrateSalonChartDetail(db, targetRow, currentAccountId, staff, {
        canEditChart: canEdit,
      });
      selection = {
        status: 'selected',
        chartId: selectedChart.id,
        bookingId: selectedChart.bookingId,
        message: null,
      };
    }
  } else if (requestedBookingId) {
    const [chartForBooking, bookingSummary] = await Promise.all([
      db.prepare(
        `SELECT id
           FROM salon_visit_charts
          WHERE friend_id = ?1
            AND booking_id = ?2
            AND lifecycle_status <> 'archived'
            AND ${friendInAuthorizedStoreWhereSql('?1', '?3')}
          ORDER BY CASE WHEN lifecycle_status = 'active' THEN 0 ELSE 1 END ASC,
                   updated_at DESC
          LIMIT 1`,
      ).bind(friendId, requestedBookingId, currentAccountId).first<{ id: string }>(),
      loadBookingSummaryForFriend(db, friendId, requestedBookingId, currentAccountId, staff),
    ]);

    if (chartForBooking) {
      const targetRow = await loadSalonChartRowById(db, friendId, chartForBooking.id, currentAccountId);
      if (targetRow) {
        const readable = canStaffReadChartRow(
          staff,
          targetRow.line_account_id,
          targetRow.staff_id,
          targetRow.visibility_scope,
          currentAccountId,
          myActiveStaffIds,
        );
        if (!readable) {
          const preDenyGuard = await guardAuthorizedStoreBeforeRespond(c, db, friendId, currentAccountId);
          if (preDenyGuard) return preDenyGuard;
          restricted = true;
          selection = {
            status: 'restricted',
            chartId: targetRow.id,
            bookingId: requestedBookingId,
            message: RESTRICTED_CHART_MESSAGE,
          };
          await writeSalonChartRequestAudit(c, {
            lineAccountId: currentAccountId,
            action: 'salon_chart.view',
            targetKind: 'salon_visit_chart',
            targetId: targetRow.id,
            result: 'denied',
            friendId,
            after: { friendId, chartId: targetRow.id },
          });
          if (await verifyFriendInAuthorizedStore(db, friendId, currentAccountId) === 'moved') {
            return c.json({ success: false, error: '友だちが見つかりません' }, 404);
          }
        } else if (targetRow.lifecycle_status !== 'active') {
          requestedBooking = bookingSummary;
          selection = {
            status: 'archived',
            chartId: targetRow.id,
            bookingId: requestedBookingId,
            message: 'この予約のカルテは保管処理中です',
          };
        } else {
          selectedChart = await hydrateSalonChartDetail(db, targetRow, currentAccountId, staff, {
            canEditChart: canEdit,
          });
          requestedBooking = selectedChart.bookingSummary ?? bookingSummary;
          selection = {
            status: 'selected',
            chartId: selectedChart.id,
            bookingId: requestedBookingId,
            message: null,
          };
        }
      }
    } else if (bookingSummary) {
      requestedBooking = bookingSummary;
      selection = {
        status: 'booking_draft',
        chartId: null,
        bookingId: bookingSummary.id,
        message: bookingSummary.canCreateChart
          ? null
          : bookingSummary.isFromPreviousStore
            ? '引き継ぎ前の店舗の予約にはカルテを作成できません'
            : 'この予約のカルテはまだ作成されていません',
      };
    } else {
      selection = {
        status: 'booking_not_found',
        chartId: null,
        bookingId: requestedBookingId,
        message: '指定された予約が見つかりません',
      };
    }
  } else if (isInitialLoad) {
    let candidateId: string | null = readableIds[0] ?? null;
    if (!candidateId && pageRows.length > 0 && hasMore && !canBypass) {
      // 先頭ページがすべて他担当の限定カルテだった場合のみ、固定上限50件の窓内で閲覧可能な最新1件を探す。
      const lookahead = await db.prepare(
        `SELECT id, line_account_id, staff_id, visibility_scope
           FROM salon_visit_charts
          WHERE friend_id = ?1
            AND lifecycle_status = 'active'
            AND ${friendInAuthorizedStoreWhereSql('?1', '?2')}
          ORDER BY visit_date DESC, created_at DESC, line_account_id ASC, rowid ASC
          LIMIT 50`,
      ).bind(friendId, currentAccountId).all<{
        id: string;
        line_account_id: string;
        staff_id: string | null;
        visibility_scope: SalonChartVisibilityScope;
      }>();
      const found = (lookahead.results ?? []).find((row) => canStaffReadChartRow(
        staff,
        row.line_account_id,
        row.staff_id,
        row.visibility_scope,
        currentAccountId,
        myActiveStaffIds,
      ));
      candidateId = found?.id ?? null;
    }

    if (candidateId) {
      const targetRow = await loadSalonChartRowById(db, friendId, candidateId, currentAccountId);
      if (targetRow && targetRow.lifecycle_status === 'active') {
        selectedChart = await hydrateSalonChartDetail(db, targetRow, currentAccountId, staff, {
          canEditChart: canEdit,
        });
        selection = {
          status: 'selected',
          chartId: selectedChart.id,
          bookingId: selectedChart.bookingId,
          message: null,
        };
      }
    } else if (pageRows.length > 0) {
      selection = {
        status: 'restricted',
        chartId: pageRows[0]!.id,
        bookingId: null,
        message: RESTRICTED_CHART_MESSAGE,
      };
    }
  } else {
    selection = {
      status: 'page_only',
      chartId: null,
      bookingId: null,
      message: null,
    };
  }

  // 別々に読んだ結果を組み立てて閲覧監査を記録する直前に、友だちの現在店舗と非削除を再確認する。
  const beforeAuditGuard = await guardAuthorizedStoreBeforeRespond(c, db, friendId, currentAccountId);
  if (beforeAuditGuard) return beforeAuditGuard;

  // 初期表示時（または明示指定時）に存在する注意行と展開されたカルテの閲覧監査をそれぞれ1時間集約で記録する。
  const hasExistingNotes = notesData.note !== null || notesData.previousNotes.length > 0;
  if (isInitialLoad && hasExistingNotes) {
    const anyAttention = Boolean(
      notesData.note?.isAttention
      || notesData.previousNotes.some((n) => n.isAttention),
    );
    const noteSourceId = await buildSalonChartViewSourceId(
      currentAccountId,
      staff.id,
      'note',
      friendId,
    );
    await writeSalonChartRequestAudit(c, {
      lineAccountId: currentAccountId,
      sourceKind: SALON_CHART_VIEW_SOURCE_KIND,
      sourceId: noteSourceId,
      action: 'salon_chart_note.view',
      targetKind: 'salon_chart_note',
      targetId: friendId,
      result: 'success',
      friendId,
      after: {
        friendId,
        isAttention: anyAttention,
      },
    });
  }

  if (selectedChart) {
    const chartSourceId = await buildSalonChartViewSourceId(
      currentAccountId,
      staff.id,
      'chart',
      selectedChart.id,
    );
    await writeSalonChartRequestAudit(c, {
      lineAccountId: currentAccountId,
      sourceKind: SALON_CHART_VIEW_SOURCE_KIND,
      sourceId: chartSourceId,
      action: 'salon_chart.view',
      targetKind: 'salon_visit_chart',
      targetId: selectedChart.id,
      result: 'success',
      friendId,
      after: {
        friendId,
        chartId: selectedChart.id,
        visibilityScope: selectedChart.visibilityScope,
        staffId: selectedChart.staffId,
      },
    });
  }

  // 監査書込み待機中に引き継ぎまたは本人削除が完了した場合も、中身を一切返さず破棄する。
  const finalRespondGuard = await guardAuthorizedStoreBeforeRespond(c, db, friendId, currentAccountId);
  if (finalRespondGuard) return finalRespondGuard;

  const responseData: SalonChartOverviewResponse = {
    friendId,
    lineAccountId: currentAccountId,
    accountName: currentAccountName,
    hasAnyContent: hasExistingNotes || items.length > 0,
    note: notesData.note,
    previousNotes: notesData.previousNotes,
    items,
    selectedChart,
    requestedBooking,
    restricted,
    selection,
    staffOptions,
    permissions: {
      readOnly: Boolean(staff.readOnly || staff.hqRole === 'viewer' || !canEdit),
      canCreate: canEdit,
      canEditNote: canEdit,
      canBypassAssignedRestriction: canBypass,
      canManageRestrictedStaffAssignment: canEdit && canBypass,
      canArchive,
      myStaffIds: [...myActiveStaffIds],
    },
    paging: {
      limit,
      hasMore,
      nextCursor,
    },
  };

  return c.json({
    success: true,
    data: responseData,
  });
}

/**
 * 指定した現役カルテ1件の詳細と確定添付写真を返す。
 * 権限外の限定カルテは中身を一切返さず403と拒否監査を記録し、保管済みは410を返す。
 */
export async function getFriendSalonChartDetail(c: Context<Env>): Promise<Response> {
  c.header('Cache-Control', 'private, no-store');
  const db = c.env.DB;
  const staff = c.get('staff');
  const chartId = (c.req.param('chartId') ?? '').trim();

  const payloadResult = await readSalonScopeJsonPayload(c);
  if (!payloadResult.ok) return payloadResult.response;

  const scopeResult = await resolveSalonFriendScope(c, {
    body: payloadResult.value.body,
    rawJsonText: payloadResult.value.rawJsonText,
  });
  if (!scopeResult.ok) return scopeResult.response;
  const { friendId, currentAccountId } = scopeResult.scope;

  if (!chartId) {
    return c.json({ success: false, error: 'カルテが見つかりません' }, 404);
  }

  if (!staff || !canViewSalonCharts(staff)) {
    const preDenyGuard = await guardAuthorizedStoreBeforeRespond(c, db, friendId, currentAccountId);
    if (preDenyGuard) return preDenyGuard;
    await writeSalonChartRequestAudit(c, {
      lineAccountId: currentAccountId,
      action: 'salon_chart.view',
      targetKind: 'salon_visit_chart',
      targetId: chartId,
      result: 'denied',
      friendId,
      after: { friendId, chartId },
    });
    if (await verifyFriendInAuthorizedStore(db, friendId, currentAccountId) === 'moved') {
      return c.json({ success: false, error: '友だちが見つかりません' }, 404);
    }
    return c.json({ success: false, error: 'この操作を実行する権限がありません' }, 403);
  }

  const row: DbSalonChartRow | null = await loadSalonChartRowById(db, friendId, chartId, currentAccountId);
  if (!row) {
    const missingGuard = await guardAuthorizedStoreBeforeRespond(c, db, friendId, currentAccountId);
    if (missingGuard) return missingGuard;
    return c.json({ success: false, error: 'カルテが見つかりません' }, 404);
  }

  if (row.visibility_scope === 'assigned_and_managers') {
    const allowedByManagerOrHq = canBypassAssignedChartRestriction(staff);
    const allowedByAssignedSelf = !allowedByManagerOrHq
      && row.line_account_id === currentAccountId
      && await isAssignedSalonChartStaffSelf(db, row.staff_id, currentAccountId, staff.id, friendId);
    if (!allowedByManagerOrHq && !allowedByAssignedSelf) {
      const preDenyGuard = await guardAuthorizedStoreBeforeRespond(c, db, friendId, currentAccountId);
      if (preDenyGuard) return preDenyGuard;
      await writeSalonChartRequestAudit(c, {
        lineAccountId: currentAccountId,
        action: 'salon_chart.view',
        targetKind: 'salon_visit_chart',
        targetId: row.id,
        result: 'denied',
        friendId,
        after: { friendId, chartId: row.id },
      });
      if (await verifyFriendInAuthorizedStore(db, friendId, currentAccountId) === 'moved') {
        return c.json({ success: false, error: '友だちが見つかりません' }, 404);
      }
      return c.json({
        success: false,
        code: 'chart_restricted',
        error: RESTRICTED_CHART_MESSAGE,
      }, 403);
    }
  }

  if (await customerDeletionPending(db, friendId)) {
    return c.json({
      success: false,
      code: 'friend_deleting',
      error: 'この友だちのデータは削除中です',
    }, 409);
  }

  if (row.lifecycle_status !== 'active') {
    return c.json({
      success: false,
      code: 'chart_archived',
      error: 'このカルテは保管されました',
    }, 410);
  }

  const chart = await hydrateSalonChartDetail(db, row, currentAccountId, staff, {
    canEditChart: canEditSalonCharts(staff),
  });

  const beforeAuditGuard = await guardAuthorizedStoreBeforeRespond(c, db, friendId, currentAccountId);
  if (beforeAuditGuard) return beforeAuditGuard;

  const sourceId = await buildSalonChartViewSourceId(currentAccountId, staff.id, 'chart', chart.id);
  await writeSalonChartRequestAudit(c, {
    lineAccountId: currentAccountId,
    sourceKind: SALON_CHART_VIEW_SOURCE_KIND,
    sourceId,
    action: 'salon_chart.view',
    targetKind: 'salon_visit_chart',
    targetId: chart.id,
    result: 'success',
    friendId,
    after: {
      friendId,
      chartId: chart.id,
      visibilityScope: chart.visibilityScope,
      staffId: chart.staffId,
    },
  });

  const finalRespondGuard = await guardAuthorizedStoreBeforeRespond(c, db, friendId, currentAccountId);
  if (finalRespondGuard) return finalRespondGuard;

  return c.json({
    success: true,
    data: { chart },
  });
}
