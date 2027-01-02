import { orderFor } from './restaurant-delivery-common.js';
import type { DeliveryOrderRow } from './restaurant-delivery-types.js';
import type { Hono } from 'hono';

import type { Env } from '../worker-env.js';
import { requireRole } from '../middleware/role-guard.js';

import { dbFor } from '../services/db-router.js';
import { fail } from './restaurant-google.js';

import { DELIVERY_SERVICE_LABELS, deliverySendEnabled, deliveryTargetFingerprint, isDeliveryService, judgeUrgency, nowSec, summarizeOrderItems, tokyoDateText, tokyoDayRange, uberOAuthClient } from '../services/restaurant-delivery.js';
import type { DeliveryOrderStatus } from '../services/restaurant-delivery.js';
import type { DeliveryService } from '../services/delivery-service-types.js';
import { pendingResultsFor } from '../services/restaurant-delivery-unconfirmed.js';
import { ORDER_STATUS_LABELS, isoOrNull, deliveryStore, serviceStates, cookingCountFor, itemsForOrders } from './restaurant-delivery-common.js';
import { syncOnListRead } from './restaurant-delivery-intake.js';

export function registerDeliveryOrderReads(restaurantDelivery: Hono<Env>): void {
  // ---------- D-1 `kDQHr` 受注一覧 ----------

  /**
   * 承認済みデザイン D-1 のタブは「新着」「調理中」「受け渡し済み」「すべて」の4つ。
   *
   * 「新着」「調理中」はまだ手が離れていない注文なので、日付で切らずに全部出す。
   * 日をまたいだ注文を画面から消すと、店が気づけないまま残ってしまう。
   * 「受け渡し済み」「すべて」は本日（日本時間）を数える。過去の分はD-4で見る。
   */
  type OrderTab = 'all' | 'new' | 'cooking' | 'handed_over';

  function orderTabFrom(value: string | undefined): OrderTab {
    if (value === 'new' || value === 'cooking' || value === 'handed_over' || value === 'all') {
      return value;
    }
    return 'all';
  }

  /** 1日ぶんの件数と金額をサービス・状態ごとに数えるSQL。本日と前日で同じものを使う。 */
  const DAY_SUMMARY_SQL = `SELECT service,
          status,
          COUNT(*) AS count,
          COALESCE(SUM(total_amount), 0) AS amount
     FROM rt_delivery_orders
    WHERE store_id = ? AND received_at >= ? AND received_at < ?
    GROUP BY service, status`;

  /**
   * 平均準備時間。受け付けてから準備完了（または受け渡し）までの秒数。
   * どちらかの時刻が無い注文は平均に入れない（0分として混ぜると実態より短く出る）。
   */
  const PREP_SECONDS_SQL = `SELECT AVG(COALESCE(ready_at, handed_over_at) - accepted_at) AS seconds
     FROM rt_delivery_orders
    WHERE store_id = ? AND received_at >= ? AND received_at < ?
      AND accepted_at IS NOT NULL
      AND COALESCE(ready_at, handed_over_at) IS NOT NULL`;

  interface DaySummaryRow {
    service: DeliveryService;
    status: DeliveryOrderStatus;
    count: number;
    amount: number;
  }

  interface DaySummary {
    /** 売上に数える注文の件数（キャンセル・拒否を除く）。 */
    count: number;
    amount: number;
    handedOverCount: number;
    /** キャンセル・拒否の件数。件数・売上には混ぜず、「すべて」の数だけに足す。 */
    canceledCount: number;
    byService: Map<DeliveryService, { count: number; amount: number }>;
  }

  function summarizeDay(rows: DaySummaryRow[] | undefined): DaySummary {
    const summary: DaySummary = {
      count: 0,
      amount: 0,
      handedOverCount: 0,
      canceledCount: 0,
      byService: new Map(),
    };
    for (const row of rows ?? []) {
      if (row.status === 'canceled' || row.status === 'rejected') {
        summary.canceledCount += row.count;
        continue;
      }
      summary.count += row.count;
      summary.amount += row.amount;
      if (row.status === 'handed_over') {
        summary.handedOverCount += row.count;
      }
      const current = summary.byService.get(row.service) ?? { count: 0, amount: 0 };
      current.count += row.count;
      current.amount += row.amount;
      summary.byService.set(row.service, current);
    }
    return summary;
  }

  /** 平均の秒を分にする。平均が取れないときは数を作らず null（画面は「—」にする）。 */
  function averageMinutes(seconds: number | null | undefined): number | null {
    if (typeof seconds !== 'number' || !Number.isFinite(seconds)) return null;
    return Math.max(0, Math.round(seconds / 60));
  }

  /** 前日比の割合。前日が0件のときは割合にならないので null を返す。 */
  function percentDelta(today: number, previous: number): number | null {
    if (previous <= 0) return null;
    return Math.round(((today - previous) / previous) * 100);
  }

  restaurantDelivery.get(
    '/api/restaurant-test/delivery/orders',
    requireRole('owner', 'admin', 'staff'),
    async (c) => {
      const store = await deliveryStore(c);
      if (!store) return fail(c, 404, 'このLINEアカウントに店舗が紐付いていません');
      const now = nowSec();
      const today = tokyoDayRange(null, now);
      const db = dbFor(c.env, store.id);
      const tab = orderTabFrom(c.req.query('tab'));
      const serviceFilter = c.req.query('service');
      if (serviceFilter && !isDeliveryService(serviceFilter)) {
        return fail(c, 400, '対象のサービスが選べていません');
      }
      const rawQuery = (c.req.query('q') ?? '').trim();
      if (rawQuery.length > 200) {
        return fail(c, 400, '検索語は200文字以内にしてください');
      }
      const rawSort = c.req.query('sort');
      if (rawSort !== undefined && rawSort !== '' && rawSort !== 'newest' && rawSort !== 'oldest') {
        return fail(c, 400, '並び順を確認してください');
      }
      const sortDirection = rawSort === 'oldest' ? 'ASC' : 'DESC';
      let ordersPageLimit = 200;
      const rawLimit = c.req.query('limit');
      if (rawLimit !== undefined && rawLimit !== '') {
        if (!/^\d+$/.test(rawLimit) || !Number.isSafeInteger(Number(rawLimit)) || Number(rawLimit) < 1 || Number(rawLimit) > 200) {
          return fail(c, 400, '件数の指定を確認してください');
        }
        ordersPageLimit = Number(rawLimit);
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
        offset = (Number(rawPage) - 1) * ordersPageLimit;
      }

      // 前日と比べるために、同じ数え方で前日ぶんも取る（D-1のKPIの札）。
      const yesterday = tokyoDayRange(tokyoDateText(now - 24 * 60 * 60), now);

      const loadedStates = await serviceStates(c, store);
      // 停止の期限が過ぎた・落ちた送信が残ったサービスは、一覧を読んだこの時点でそろえる（D-6の約束）。閲覧専用では外部送信・状態更新を起こさない。
      const { states, sync } = await syncOnListRead(c, store, loadedStates, now);

      const bindings: unknown[] = [store.id];
      let tabClause: string;
      if (tab === 'new') {
        tabClause = "status = 'new'";
      } else if (tab === 'cooking') {
        tabClause = "status IN ('cooking','ready')";
      } else if (tab === 'handed_over') {
        tabClause = "status = 'handed_over' AND received_at >= ? AND received_at < ?";
        bindings.push(today.from, today.to);
      } else {
        tabClause = "(status IN ('new','cooking','ready') OR (received_at >= ? AND received_at < ?))";
        bindings.push(today.from, today.to);
      }
      let serviceClause = '';
      if (serviceFilter) {
        serviceClause = ' AND service = ?';
        bindings.push(serviceFilter);
      }
      let searchClause = '';
      if (rawQuery) {
        searchClause = ` AND (instr(lower(order_number), lower(?)) > 0
          OR EXISTS (
            SELECT 1 FROM rt_delivery_order_items oi
             WHERE oi.order_id = rt_delivery_orders.id
               AND instr(lower(oi.name), lower(?)) > 0
          ))`;
        bindings.push(rawQuery, rawQuery);
      }

      type OrdersMetaPageRow = Partial<DeliveryOrderRow> & {
        __total: number;
        __selectable_count: number;
        __effective_offset: number;
      };

      // タブ件数・KPI・総数・ページ番号の丸め・現在ページの注文行を1つのbatchで同時点から読み取る。
      const readOrdersSnapshot = async (targetOffset: number) => {
        const [
          openCountRows,
          todayRows,
          yesterdayRows,
          todayPrepRows,
          yesterdayPrepRows,
          openRows,
          pageAndMetaRows,
        ] = await db.batch([
          db
            .prepare(
              `SELECT status, COUNT(*) AS count FROM rt_delivery_orders
              WHERE store_id = ? AND status IN ('new','cooking','ready')
              GROUP BY status`,
            )
            .bind(store.id),
          db.prepare(DAY_SUMMARY_SQL).bind(store.id, today.from, today.to),
          db.prepare(DAY_SUMMARY_SQL).bind(store.id, yesterday.from, yesterday.to),
          db.prepare(PREP_SECONDS_SQL).bind(store.id, today.from, today.to),
          db.prepare(PREP_SECONDS_SQL).bind(store.id, yesterday.from, yesterday.to),
          db
            .prepare(
              `SELECT id, status, received_at, wanted_at, item_count FROM rt_delivery_orders
              WHERE store_id = ? AND status IN ('new','cooking')`,
            )
            .bind(store.id),
          db
            .prepare(
              `WITH filtered AS MATERIALIZED (
                SELECT * FROM rt_delivery_orders
                WHERE store_id = ? AND (${tabClause})${serviceClause}${searchClause}
              ),
              meta AS (
                SELECT
                  COUNT(*) AS total,
                  COALESCE(SUM(CASE
                    WHEN status = 'new' AND service <> 'ubereats'
                      AND NOT EXISTS (
                        SELECT 1 FROM rt_delivery_dispatches d
                         WHERE d.store_id = filtered.store_id
                           AND d.target_kind = 'order'
                           AND d.target_id = filtered.id
                           AND d.status = 'pending'
                      )
                    THEN 1 ELSE 0
                  END), 0) AS selectable_count,
                  CASE
                    WHEN COUNT(*) > 0 AND CAST(? AS INTEGER) >= COUNT(*) THEN ((COUNT(*) - 1) / CAST(? AS INTEGER)) * CAST(? AS INTEGER)
                    WHEN COUNT(*) = 0 THEN 0
                    ELSE CAST(? AS INTEGER)
                  END AS effective_offset
                FROM filtered
              )
              SELECT
                m.total AS __total,
                m.selectable_count AS __selectable_count,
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
              ...bindings,
              targetOffset,
              ordersPageLimit,
              ordersPageLimit,
              targetOffset,
              ordersPageLimit,
              targetOffset,
              targetOffset,
            ),
        ]);

        const nextTodaySummary = summarizeDay((todayRows.results ?? []) as DaySummaryRow[]);
        const nextYesterdaySummary = summarizeDay((yesterdayRows.results ?? []) as DaySummaryRow[]);
        const nextTabCounts = { all: 0, new: 0, cooking: 0, handed_over: 0 };
        for (const row of (openCountRows.results ?? []) as Array<{
          status: DeliveryOrderStatus;
          count: number;
        }>) {
          if (row.status === 'new') nextTabCounts.new = row.count;
          if (row.status === 'cooking' || row.status === 'ready') {
            nextTabCounts.cooking += row.count;
          }
        }
        nextTabCounts.handed_over = nextTodaySummary.handedOverCount;
        // 「すべて」は本日の注文と、まだ手が離れていない注文の合計。
        nextTabCounts.all =
          nextTabCounts.new +
          nextTabCounts.cooking +
          nextTabCounts.handed_over +
          nextTodaySummary.canceledCount;

        const openOrderRows = (openRows.results ?? []) as Array<
          Pick<DeliveryOrderRow, 'id' | 'status' | 'received_at' | 'wanted_at' | 'item_count'>
        >;
        const nextCookingCount = openOrderRows.length;
        const nextUrgentCount = openOrderRows.filter(
          (row) =>
            judgeUrgency({
              status: row.status,
              receivedAt: row.received_at,
              wantedAt: row.wanted_at,
              itemCount: row.item_count,
              cookingCount: nextCookingCount,
              now,
            }).urgency === 'urgent',
        ).length;

        const todayPrepRow = (todayPrepRows.results ?? [])[0] as { seconds: number | null } | undefined;
        const yesterdayPrepRow = (yesterdayPrepRows.results ?? [])[0] as
          | { seconds: number | null }
          | undefined;
        const metaRows = (pageAndMetaRows.results ?? []) as OrdersMetaPageRow[];
        const firstMeta = metaRows[0];
        const nextTotal = Number(firstMeta?.__total ?? 0);
        const nextSelectableCount = Number(firstMeta?.__selectable_count ?? 0);
        const nextEffectiveOffset = Number(firstMeta?.__effective_offset ?? 0);
        const nextOrders: DeliveryOrderRow[] = [];
        for (const row of metaRows) {
          const {
            __total: _total,
            __selectable_count: _selectable,
            __effective_offset: _offset,
            ...orderRow
          } = row;
          if (typeof orderRow.id === 'string' && orderRow.id.length > 0) {
            nextOrders.push(orderRow as DeliveryOrderRow);
          }
        }

        return {
          todaySummary: nextTodaySummary,
          yesterdaySummary: nextYesterdaySummary,
          tabCounts: nextTabCounts,
          cookingCount: nextCookingCount,
          urgentCount: nextUrgentCount,
          todayPrepMinutes: averageMinutes(todayPrepRow?.seconds),
          yesterdayPrepMinutes: averageMinutes(yesterdayPrepRow?.seconds),
          total: nextTotal,
          selectableCount: nextSelectableCount,
          effectiveOffset: nextEffectiveOffset,
          orders: nextOrders,
        };
      };

      let snapshot = await readOrdersSnapshot(offset);
      if (
        (snapshot.total > 0 && snapshot.orders.length === 0) ||
        (!serviceFilter && !rawQuery && snapshot.tabCounts[tab] !== snapshot.total)
      ) {
        snapshot = await readOrdersSnapshot(
          snapshot.total > 0
            ? Math.floor((snapshot.total - 1) / ordersPageLimit) * ordersPageLimit
            : 0,
        );
      }

      const {
        todaySummary,
        yesterdaySummary,
        tabCounts,
        cookingCount,
        urgentCount,
        todayPrepMinutes,
        yesterdayPrepMinutes,
        total,
        selectableCount,
        effectiveOffset,
        orders,
      } = snapshot;
      const hasMore = effectiveOffset + orders.length < total;
      const orderIds = orders.map((row) => row.id);
      const [items, unconfirmed] = await Promise.all([
        itemsForOrders(c, store, orderIds),
        pendingResultsFor(db, store.id, orderIds, now),
      ]);

      return c.json({
        success: true,
        store: { id: store.id, name: store.name },
        // D-1上段のサービスカード。接続と受付の状況、本日の件数を出す。
        services: await Promise.all(states.map(async (state) => ({
          service: state.service,
          label: DELIVERY_SERVICE_LABELS[state.service],
          connectionStatus: state.connection_status,
          version: state.version,
          target: await deliveryTargetFingerprint(c.env, state.service),
          ...(state.service === 'ubereats' ? {
            orderActionsEnabled: state.connection_status === 'connected'
              && deliverySendEnabled(c.env) && uberOAuthClient(c.env) !== null
              && Boolean(c.env.LINE_CREDENTIAL_ENCRYPTION_KEY?.trim()),
          } : {}),
          intakeStatus: state.intake_status,
          stopUntil: isoOrNull(state.stop_until),
          // 相手の受付の状態とそろっているか。confirmed・sending（確認中）・needs_check（相手の画面でも確かめてほしい）。
          // checkMark は［確かめました］で送り返す印（見た時の試みの数）。見た後に試みが増えていたら確かめさせない。
          // checkReason は要確認の理由、checkMessage はお店の人へ出す文（停止と再開のどちらが分からないかが分かる）。別の店の名前や有無は出さない。
          // autoRetryAt は、期限の過ぎた停止への自動の再開が断られて、次に送るまで待っている時の次の時刻（待っていなければ null）。
          // autoGiveUpAt は、次の送り直しが2時間の上限を過ぎるので自動の再開をやめる時刻（そうでなければ null）。
          ...(sync.has(state.service)
            ? { sync: sync.get(state.service)!.sync, syncDirection: sync.get(state.service)!.syncDirection, checkMark: sync.get(state.service)!.checkMark, checkReason: sync.get(state.service)!.checkReason,
              checkMessage: sync.get(state.service)!.checkMessage, autoRetryAt: isoOrNull(sync.get(state.service)!.autoRetryAt),
              autoGiveUpAt: isoOrNull(sync.get(state.service)!.autoGiveUpAt) }
            : {}),
          todayCount: todaySummary.byService.get(state.service)?.count ?? 0,
          todayAmount: todaySummary.byService.get(state.service)?.amount ?? 0,
        }))),
        /**
         * D-1のKPI4枚。「本日の注文」「本日の売上」「急ぎ対応」「平均準備時間」。
         * 前日と比べられないとき（前日が0件、平均が取れない）は数を作らず null を返し、
         * 画面側で「—」にする。
         */
        kpis: {
          todayCount: todaySummary.count,
          todayCountDelta: todaySummary.count - yesterdaySummary.count,
          handedOverCount: todaySummary.handedOverCount,
          todaySales: todaySummary.amount,
          todaySalesDeltaPercent: percentDelta(todaySummary.amount, yesterdaySummary.amount),
          averageAmount:
            todaySummary.count > 0 ? Math.round(todaySummary.amount / todaySummary.count) : null,
          urgentCount,
          averagePrepMinutes: todayPrepMinutes,
          averagePrepMinutesDelta:
            todayPrepMinutes === null || yesterdayPrepMinutes === null
              ? null
              : todayPrepMinutes - yesterdayPrepMinutes,
        },
        tab,
        tabCounts,
        total,
        selectableCount,
        limit: ordersPageLimit,
        offset: effectiveOffset,
        page: Math.floor(effectiveOffset / ordersPageLimit) + 1,
        hasMore,
        orders: orders.map((row) => {
          const urgency = judgeUrgency({
            status: row.status,
            receivedAt: row.received_at,
            wantedAt: row.wanted_at,
            itemCount: row.item_count,
            cookingCount,
            now,
          });
          return {
            id: row.id,
            version: row.version,
            service: row.service,
            serviceLabel: DELIVERY_SERVICE_LABELS[row.service],
            orderNumber: row.order_number,
            status: row.status,
            statusLabel: ORDER_STATUS_LABELS[row.status],
            totalAmount: row.total_amount,
            itemCount: row.item_count,
            itemSummary: summarizeOrderItems(items.get(row.id) ?? []),
            urgency: urgency.urgency,
            urgencyReason: urgency.reason,
            receivedAt: isoOrNull(row.received_at),
            wantedAt: isoOrNull(row.wanted_at),
            // 送信の結果が分からない（unknown）・ほかの端末が送っている（in_progress）注文の印。ふだんは null。
            pendingResult: unconfirmed.get(row.id) ?? null,
          };
        }),
      });
    },
  );

  // ---------- D-2 `hjdqV` 受注詳細 ----------

  restaurantDelivery.get(
    '/api/restaurant-test/delivery/orders/:id',
    requireRole('owner', 'admin', 'staff'),
    async (c) => {
      const store = await deliveryStore(c);
      if (!store) return fail(c, 404, 'このLINEアカウントに店舗が紐付いていません');
      const order = await orderFor(c, store, c.req.param('id'));
      if (!order) return fail(c, 404, 'この注文は見つかりません');
      const now = nowSec();
      const [items, cookingCount, unconfirmed] = await Promise.all([
        itemsForOrders(c, store, [order.id]),
        cookingCountFor(c, store),
        pendingResultsFor(dbFor(c.env, store.id), store.id, [order.id], now),
      ]);
      // 急ぎ度は読み出しのたびに判定し直す。画面には結果と理由の文だけを出す。
      const urgency = judgeUrgency({
        status: order.status,
        receivedAt: order.received_at,
        wantedAt: order.wanted_at,
        itemCount: order.item_count,
        cookingCount,
        now,
      });
      return c.json({
        success: true,
        order: {
          id: order.id,
          version: order.version,
          service: order.service,
          serviceLabel: DELIVERY_SERVICE_LABELS[order.service],
          orderNumber: order.order_number,
          status: order.status,
          statusLabel: ORDER_STATUS_LABELS[order.status],
          totalAmount: order.total_amount,
          currency: order.currency,
          itemCount: order.item_count,
          urgency: urgency.urgency,
          urgencyReason: urgency.reason,
          // 受け取り情報。
          pickupMethod: order.pickup_method,
          wantedAt: isoOrNull(order.wanted_at),
          customerNote: order.customer_note,
          cancelReasonCode: order.cancel_reason_code,
          canceledBy: order.canceled_by,
          receivedAt: isoOrNull(order.received_at),
          acceptedAt: isoOrNull(order.accepted_at),
          readyAt: isoOrNull(order.ready_at),
          handedOverAt: isoOrNull(order.handed_over_at),
          canceledAt: isoOrNull(order.canceled_at),
          pendingResult: unconfirmed.get(order.id) ?? null,
        },
        items: (items.get(order.id) ?? []).map((item) => ({
          name: item.name,
          note: item.note,
          quantity: item.quantity,
          amount: item.amount,
        })),
      });
    },
  );

}
