import type { DeliveryOrderRow } from './restaurant-delivery-types.js';
import type { Hono } from 'hono';
import type { Context } from 'hono';
import type { Env } from '../worker-env.js';
import { requireRole } from '../middleware/role-guard.js';
import { auditLog } from '../lib/audit-log.js';
import { dbFor } from '../services/db-router.js';
import { accountId, fail } from './restaurant-google.js';
import type { StoreContext } from './restaurant-google.js';
import { DELIVERY_SERVICES, DELIVERY_SERVICE_LABELS, isDeliveryService, nowSec, summarizeOrderItems, tokyoDayRange } from '../services/restaurant-delivery.js';
import type { DeliveryOrderStatus } from '../services/restaurant-delivery.js';
import type { DeliveryService } from '../services/delivery-service-types.js';
import { CSV_MAX_ROWS, csvCell, ORDER_STATUS_LABELS, isoOrNull, deliveryStore, itemsForOrders } from './restaurant-delivery-common.js';

export function registerDeliveryHistory(restaurantDelivery: Hono<Env>): void {
  // ---------- D-4 `OzHLO` 履歴とCSV ----------

  /** 履歴の絞り込み。日付は日本時間、サービスと状態は選択肢だけを通す。 */
  function historyFilter(c: Context<Env>, now: number):
    | { ok: true; from: number; to: number; fromText: string; toText: string;
        service: DeliveryService | null; status: DeliveryOrderStatus | null; query: string }
    | { ok: false; error: string } {
    const fromRange = tokyoDayRange(c.req.query('from'), now);
    const toRange = tokyoDayRange(c.req.query('to'), now);
    if (fromRange.from > toRange.from) {
      return { ok: false, error: '開始日は終了日より前にしてください' };
    }
    const serviceText = c.req.query('service');
    if (serviceText && !isDeliveryService(serviceText)) {
      return { ok: false, error: '対象のサービスが選べていません' };
    }
    const statusText = c.req.query('status');
    if (statusText && !(statusText in ORDER_STATUS_LABELS)) {
      return { ok: false, error: '対象の状態が選べていません' };
    }
    const query = (c.req.query('q') ?? '').trim();
    if (query.length > 200) {
      return { ok: false, error: '検索語は200文字以内にしてください' };
    }
    return {
      ok: true,
      from: fromRange.from,
      // 終了日はその日を含める。
      to: toRange.to,
      fromText: fromRange.dateText,
      toText: toRange.dateText,
      service: serviceText ? (serviceText as DeliveryService) : null,
      status: statusText ? (statusText as DeliveryOrderStatus) : null,
      query,
    };
  }

  function historyQuery(
    store: StoreContext,
    filter: Extract<ReturnType<typeof historyFilter>, { ok: true }>,
  ): { where: string; binds: unknown[] } {
    const binds: unknown[] = [store.id, filter.from, filter.to];
    let where = 'store_id = ? AND received_at >= ? AND received_at < ?';
    if (filter.service) {
      where += ' AND service = ?';
      binds.push(filter.service);
    }
    if (filter.status) {
      where += ' AND status = ?';
      binds.push(filter.status);
    }
    if (filter.query) {
      where += ` AND (instr(lower(order_number), lower(?)) > 0
        OR EXISTS (
          SELECT 1 FROM rt_delivery_order_items oi
           WHERE oi.order_id = rt_delivery_orders.id
             AND instr(lower(oi.name), lower(?)) > 0
        ))`;
      binds.push(filter.query, filter.query);
    }
    return { where, binds };
  }

  restaurantDelivery.get(
    '/api/restaurant-test/delivery/history',
    requireRole('owner', 'admin', 'staff'),
    async (c) => {
      const store = await deliveryStore(c);
      if (!store) return fail(c, 404, 'このLINEアカウントに店舗が紐付いていません');
      const now = nowSec();
      const filter = historyFilter(c, now);
      if (!filter.ok) return fail(c, 400, filter.error);
      const rawSort = c.req.query('sort');
      if (rawSort !== undefined && rawSort !== '' && rawSort !== 'newest' && rawSort !== 'oldest') {
        return fail(c, 400, '並び順を確認してください');
      }
      const sortDirection = rawSort === 'oldest' ? 'ASC' : 'DESC';
      let historyPageLimit = 200;
      const rawLimit = c.req.query('limit');
      if (rawLimit !== undefined && rawLimit !== '') {
        if (!/^\d+$/.test(rawLimit) || !Number.isSafeInteger(Number(rawLimit)) || Number(rawLimit) < 1 || Number(rawLimit) > 200) {
          return fail(c, 400, '件数の指定を確認してください');
        }
        historyPageLimit = Number(rawLimit);
      }
      const rawOffset = c.req.query('offset');
      const rawPage = c.req.query('page');
      let offset = 0;
      if (rawOffset !== undefined && rawOffset !== '') {
        if (!/^\d+$/.test(rawOffset) || !Number.isSafeInteger(Number(rawOffset)) || Number(rawOffset) > 100_000) {
          return fail(c, 400, 'ページの指定を確認してください');
        }
        offset = Number(rawOffset);
      } else if (rawPage !== undefined && rawPage !== '') {
        if (!/^\d+$/.test(rawPage) || !Number.isSafeInteger(Number(rawPage)) || Number(rawPage) < 1 || Number(rawPage) > 10_000) {
          return fail(c, 400, 'ページの指定を確認してください');
        }
        offset = (Number(rawPage) - 1) * historyPageLimit;
      }
      const { where, binds } = historyQuery(store, filter);
      const db = dbFor(c.env, store.id);
      type HistoryMetaPageRow = Partial<DeliveryOrderRow> & {
        __total: number;
        __active_count: number;
        __active_amount: number;
        __canceled_count: number;
        __effective_offset: number;
      };
      // 集計帯・サービス別件数・総数・ページ番号の丸め・現在ページの履歴行を1つのbatchで同時点から読み取る。
      const readHistorySnapshot = async (targetOffset: number) => {
        const [serviceTotalsRows, pageAndTotalsRows] = await db.batch([
          db
            .prepare(
              `SELECT service, COUNT(*) AS count, COALESCE(SUM(total_amount), 0) AS amount
               FROM rt_delivery_orders
              WHERE ${where} AND status NOT IN ('canceled','rejected')
              GROUP BY service`,
            )
            .bind(...binds),
          db
            .prepare(
              `WITH filtered AS MATERIALIZED (
                SELECT * FROM rt_delivery_orders WHERE ${where}
              ),
              meta AS (
                SELECT
                  COUNT(*) AS total,
                  COALESCE(SUM(CASE WHEN status IN ('canceled','rejected') THEN 0 ELSE 1 END), 0) AS active_count,
                  COALESCE(SUM(CASE WHEN status NOT IN ('canceled','rejected') THEN total_amount ELSE 0 END), 0) AS active_amount,
                  COALESCE(SUM(CASE WHEN status IN ('canceled','rejected') THEN 1 ELSE 0 END), 0) AS canceled_count,
                  CASE
                    WHEN COUNT(*) > 0 AND CAST(? AS INTEGER) >= COUNT(*) THEN ((COUNT(*) - 1) / CAST(? AS INTEGER)) * CAST(? AS INTEGER)
                    WHEN COUNT(*) = 0 THEN 0
                    ELSE CAST(? AS INTEGER)
                  END AS effective_offset
                FROM filtered
              )
              SELECT
                m.total AS __total,
                m.active_count AS __active_count,
                m.active_amount AS __active_amount,
                m.canceled_count AS __canceled_count,
                m.effective_offset AS __effective_offset,
                p.*
              FROM meta m
              LEFT JOIN (
                SELECT * FROM filtered
                ORDER BY received_at ${sortDirection}, id ${sortDirection}
                LIMIT ? OFFSET ? - (CAST(? AS INTEGER) - (SELECT effective_offset FROM meta))
              ) p ON 1 = 1`,
            )
            .bind(
              ...binds,
              targetOffset,
              historyPageLimit,
              historyPageLimit,
              targetOffset,
              historyPageLimit,
              targetOffset,
              targetOffset,
            ),
        ]);

        const serviceRows = (serviceTotalsRows.results ?? []) as Array<{
          service: DeliveryService;
          count: number;
          amount: number;
        }>;
        const metaRows = (pageAndTotalsRows.results ?? []) as HistoryMetaPageRow[];
        const firstMeta = metaRows[0];
        const nextTotal = Number(firstMeta?.__total ?? 0);
        const nextActiveCount = Number(firstMeta?.__active_count ?? 0);
        const nextActiveAmount = Number(firstMeta?.__active_amount ?? 0);
        const nextCanceledCount = Number(firstMeta?.__canceled_count ?? 0);
        const nextEffectiveOffset = Number(firstMeta?.__effective_offset ?? 0);
        const nextOrders: DeliveryOrderRow[] = [];
        for (const row of metaRows) {
          const {
            __total: _total,
            __active_count: _activeCount,
            __active_amount: _activeAmount,
            __canceled_count: _canceledCount,
            __effective_offset: _offset,
            ...orderRow
          } = row;
          if (typeof orderRow.id === 'string' && orderRow.id.length > 0) {
            nextOrders.push(orderRow as DeliveryOrderRow);
          }
        }
        const serviceCountSum = serviceRows.reduce((sum, item) => sum + item.count, 0);
        return {
          serviceRows,
          serviceCountSum,
          total: nextTotal,
          activeCount: nextActiveCount,
          activeAmount: nextActiveAmount,
          canceledCount: nextCanceledCount,
          effectiveOffset: nextEffectiveOffset,
          orders: nextOrders,
        };
      };

      let snapshot = await readHistorySnapshot(offset);
      if (
        (snapshot.total > 0 && snapshot.orders.length === 0) ||
        snapshot.serviceCountSum !== snapshot.activeCount
      ) {
        snapshot = await readHistorySnapshot(
          snapshot.total > 0
            ? Math.floor((snapshot.total - 1) / historyPageLimit) * historyPageLimit
            : 0,
        );
      }

      const {
        serviceRows,
        total,
        activeCount,
        activeAmount,
        canceledCount,
        effectiveOffset,
        orders,
      } = snapshot;
      const serviceTotalMap = new Map(serviceRows.map((row) => [row.service, row]));
      const hasMore = effectiveOffset + orders.length < total;
      const items = await itemsForOrders(
        c,
        store,
        orders.map((row) => row.id),
      );
      return c.json({
        success: true,
        range: { from: filter.fromText, to: filter.toText },
        filter: { service: filter.service, status: filter.status },
        totals: {
          count: activeCount,
          amount: activeAmount,
          canceledCount,
          byService: DELIVERY_SERVICES.filter(
            (service) => !filter.service || service === filter.service,
          ).map((service) => ({
            service,
            label: DELIVERY_SERVICE_LABELS[service],
            count: serviceTotalMap.get(service)?.count ?? 0,
            amount: serviceTotalMap.get(service)?.amount ?? 0,
          })),
        },
        total,
        limit: historyPageLimit,
        offset: effectiveOffset,
        page: Math.floor(effectiveOffset / historyPageLimit) + 1,
        hasMore,
        orders: orders.map((row) => ({
          id: row.id,
          service: row.service,
          serviceLabel: DELIVERY_SERVICE_LABELS[row.service],
          orderNumber: row.order_number,
          status: row.status,
          statusLabel: ORDER_STATUS_LABELS[row.status],
          totalAmount: row.total_amount,
          itemCount: row.item_count,
          itemSummary: summarizeOrderItems(items.get(row.id) ?? []),
          cancelReasonCode: row.cancel_reason_code,
          receivedAt: isoOrNull(row.received_at),
          handedOverAt: isoOrNull(row.handed_over_at),
        })),
      });
    },
  );

  restaurantDelivery.get(
    '/api/restaurant-test/delivery/history.csv',
    requireRole('owner', 'admin', 'staff'),
    async (c) => {
      const store = await deliveryStore(c);
      if (!store) return fail(c, 404, 'このLINEアカウントに店舗が紐付いていません');
      const now = nowSec();
      const filter = historyFilter(c, now);
      if (!filter.ok) return fail(c, 400, filter.error);
      const { where, binds } = historyQuery(store, filter);
      // 上限より1件多く引き、打ち切りが起きたかどうかを確かめる。
      const rows = await dbFor(c.env, store.id)
        .prepare(
          `SELECT * FROM rt_delivery_orders WHERE ${where}
          ORDER BY received_at DESC LIMIT ?`,
        )
        .bind(...binds, CSV_MAX_ROWS + 1)
        .all<DeliveryOrderRow>();
      const all = rows.results ?? [];
      const truncated = all.length > CSV_MAX_ROWS;
      const orders = truncated ? all.slice(0, CSV_MAX_ROWS) : all;
      const items = await itemsForOrders(
        c,
        store,
        orders.map((row) => row.id),
      );

      const header = [
        '受信日時',
        'サービス',
        '注文番号',
        '状態',
        '金額',
        '点数',
        '注文内容',
        'キャンセル理由',
        '受け渡し日時',
      ];
      const lines = [header.map(csvCell).join(',')];
      for (const row of orders) {
        lines.push(
          [
            csvCell(isoOrNull(row.received_at)),
            csvCell(DELIVERY_SERVICE_LABELS[row.service]),
            csvCell(row.order_number),
            csvCell(ORDER_STATUS_LABELS[row.status]),
            csvCell(row.total_amount),
            csvCell(row.item_count),
            csvCell(summarizeOrderItems(items.get(row.id) ?? [])),
            csvCell(row.cancel_reason_code),
            csvCell(isoOrNull(row.handed_over_at)),
          ].join(','),
        );
      }
      auditLog(
        c,
        'restaurant.delivery.history.export',
        { id: store.id, kind: 'rt_store' },
        { lineAccountId: store.lineAccountId },
      );
      c.set('outputAudit', { count: orders.length, accountId: store.lineAccountId, targetId: store.id });
      const fileName = `delivery-orders_${filter.fromText}_${filter.toText}.csv`;
      const headers: Record<string, string> = {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${fileName}"`,
        'Cache-Control': 'no-store',
        'X-Row-Count': String(orders.length),
      };
      // 打ち切った時は画面に知らせ、期間を狭めてもらう。
      if (truncated) {
        headers['X-Truncated'] = 'true';
        headers['X-Row-Limit'] = String(CSV_MAX_ROWS);
      }
      // Excelで開いた時に文字化けしないようBOMを付ける。
      return c.body(`﻿${lines.join('\r\n')}\r\n`, 200, headers);
    },
  );
}
