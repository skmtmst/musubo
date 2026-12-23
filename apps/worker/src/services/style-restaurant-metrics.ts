import type { StyleMetric } from '@line-crm/shared';

import { closuresForRangeStatement, closureAffectsTable, type ClosureRow } from './restaurant-closures.js';
import { restaurantRotationRange } from './restaurant-rotation.js';
import { rotationReadBatch } from './restaurant-rotation-read-batch.js';

import { instant, addDate, eligible, countMetric, ratio, missing } from './style-analytics-core.js';

import type { StyleAnalyticsContext } from './style-analytics-context.js';
export async function restaurantMetrics(context:StyleAnalyticsContext) {
  const {db,account,query,now,window,from,to,rows,style,metrics,analytics,period}=context;
  if (style === 'restaurant') {
    const stores = (
      await db
        .prepare('SELECT id FROM rt_stores WHERE line_account_id=?')
        .bind(account)
        .all<{ id: string }>()
    ).results.filter((s) => !query.store_id || s.id === query.store_id);
    const dates: string[] = [];
    for (
      let date = window.fromDate;
      date < window.toDate;
      date = addDate(date, 1)
    )
      dates.push(date);
    const rotationDb = rotationReadBatch(db);
    const rotationsByStore = await Promise.all(stores.map(store => restaurantRotationRange(rotationDb, store.id, dates, now)));
    const rotation = dates.flatMap((_, dateIndex) => stores.map((store, storeIndex) => ({
      storeId: store.id,
      ...rotationsByStore[storeIndex]![dateIndex]!,
    })));
    analytics.rotation = rotation;
    const openMinutes = rotation.reduce(
        (n, r) => n + (r.openTableMinutes ?? 0),
        0,
      ),
      occupiedMinutes = rotation.reduce(
        (n, r) => n + (r.occupiedTableMinutes ?? 0),
        0,
      ),
      departures = rotation.reduce((n, r) => n + r.departedGroups, 0),
      tableDays = rotation.reduce((n, r) => n + r.activeTables, 0),
      measured = rotation.reduce((n, r) => n + r.measuredDepartures, 0);
    analytics.rotationSummary = {
      turnover: ratio(
        departures,
        tableDays,
        '期間の退店組数 / 期間の営業卓日数',
      ),
      utilization: rotation.some((r) => r.occupiedTableMinutes === null)
        ? missing('営業時間または来店時刻が未取得')
        : ratio(
            occupiedMinutes,
            openMinutes,
            '期間の着席分数 / 期間の営業卓分数',
          ),
      averageStayMinutes: measured
        ? rotation.reduce((n, r) => n + r.totalStayMinutes, 0) / measured
        : null,
      noShowRate: (analytics.periodMetrics as Record<string, StyleMetric>)
        .noShowRate,
    };

    metrics.tableUtilization=(analytics.rotationSummary as {utilization:StyleMetric}).utilization;
    const currentPeople = new Map(
      period(from, to)
        .filter((r) => eligible(r) && r.status !== 'no_show')
        .map((r) => [r.personKey, r]),
    );
    const priorVisits = (key: string) =>
      rows.filter(
        (r) => r.personKey === key && r.visited && instant(r.startsAt) < from,
      ).length;
    metrics.firstTime = countMetric(
      [...currentPeople.keys()].filter((key) => priorVisits(key) === 0).length,
      '期間の予約者で期間より前の来店0回',
      '人',
    );
    metrics.regular = countMetric(
      [...currentPeople.keys()].filter((key) => priorVisits(key) >= 3).length,
      '期間の予約者で期間より前の来店3回以上',
      '人',
    );
    const queries = [
      db.prepare(`SELECT t.id,t.store_id FROM rt_tables t JOIN rt_stores s ON s.id=t.store_id WHERE s.line_account_id=? AND t.is_active=1`).bind(account),
      db.prepare(`SELECT DISTINCT l.table_id FROM rt_reservation_table_links l JOIN rt_reservations r ON r.id=l.reservation_id JOIN rt_stores s ON s.id=r.store_id WHERE s.line_account_id=? AND r.status NOT IN('cancelled','no_show') AND r.departed_at IS NULL AND (r.hold_expires_at IS NULL OR julianday(r.hold_expires_at)>julianday('now')) AND julianday(r.starts_at)<=julianday(?) AND julianday(r.ends_at)>julianday(?)`).bind(account, new Date(now).toISOString(), new Date(now).toISOString()),
      db.prepare(`SELECT COUNT(*) count FROM (SELECT t.id FROM rt_channel_close_tasks t JOIN rt_stores s ON s.id=t.store_id WHERE s.line_account_id=? AND t.status='close' UNION ALL SELECT t.id FROM rt_reservation_close_tasks t JOIN rt_stores s ON s.id=t.store_id WHERE s.line_account_id=? AND t.status='close' UNION ALL SELECT t.id FROM rt_closure_close_tasks t JOIN rt_stores s ON s.id=t.store_id WHERE s.line_account_id=? AND t.status='close' UNION ALL SELECT t.id FROM rt_inventory_window_tasks t JOIN rt_stores s ON s.id=t.store_id WHERE s.line_account_id=? AND t.status='close' AND julianday(t.ends_at)>julianday('now'))`).bind(account, account, account, account),
      ...stores.map(store => closuresForRangeStatement(db, store.id, new Date(now).toISOString(), new Date(now + 60000).toISOString())),
    ];
    const grouped: D1Result[] = [];
    for (let offset = 0; offset < queries.length; offset += 80) grouped.push(...await db.batch(queries.slice(offset, offset + 80)));
    const tables = grouped[0]!.results as Array<{ id: string; store_id: string }>;
    const occupied = grouped[1]!.results as Array<{ table_id: string }>;
    const pendingTasks = (grouped[2]!.results[0] as { count: number } | undefined)?.count ?? 0;
    const closed = stores.map((store, index) => ({ storeId: store.id, items: grouped[index + 3]!.results as ClosureRow[] }));
    metrics.mediaCloseTasks = countMetric(
      pendingTasks,
      '媒体の枠を閉じる未対応',
    );
    metrics.unseated = countMetric(
      period(from, to).filter((r) => eligible(r) && r.status !== 'no_show' && !r.departedAt && !r.slotId).length,
      '選択期間に始まる予約のうち、取消・無断・押さえ・退店済みを除く未配席',
    );
    metrics.attention.value =
      (metrics.attention.value ?? 0) +
      pendingTasks +
      (metrics.unseated.value ?? 0);
    metrics.freeTables = countMetric(
      tables.filter(
        (t) =>
          !closed.some(
            (c) =>
              c.storeId === t.store_id &&
              c.items.some((item) => closureAffectsTable(item, t.id)),
          ) &&
          (!query.store_id || t.store_id === query.store_id) &&
          !occupied.some((o) => o.table_id === t.id),
      ).length,
      '有効卓のうち現在の予約が重なっていない卓',
      '卓',
    );
    metrics.freeTables.totalTables = tables.filter(t => !query.store_id || t.store_id === query.store_id).length;
  }
}
