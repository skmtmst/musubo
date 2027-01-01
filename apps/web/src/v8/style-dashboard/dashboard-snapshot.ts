import type { StyleBooking, StyleSchedule, StyleSnapshot } from '@line-crm/shared'

/*
 * 前回の数字と予定として、この端末に残す分だけを選ぶ。
 * 開いた直後の表示に使わない物は残さない。右の列の元（アレルギー・無断歴・キャンセル待ち・次回予約がまだの人）、
 * 支払いの集計、面談の URL と場所、流入経路は、最新を読んでから出す。
 */

/** storeId は飲食だけ。取得の時に指定した店。 */
export type DashboardSnapshot = { summary: StyleSnapshot; schedule: StyleSchedule; storeId?: string }

function slimBooking(b: StyleBooking): StyleBooking {
  return {
    id: b.id, version: b.version, confirmationRevision: b.confirmationRevision, updatedAt: b.updatedAt, kind: b.kind,
    friendId: b.friendId, personKey: '', name: b.name, startsAt: b.startsAt, endsAt: b.endsAt, requestedAt: b.requestedAt,
    status: b.status, staffId: b.staffId, menuId: b.menuId, menuName: b.menuName, storeId: b.storeId, slotId: b.slotId,
    checkoutAmount: b.checkoutAmount, departedAt: b.departedAt, partySize: b.partySize, price: b.price, visited: b.visited,
    attendance: b.attendance, held: b.held, meetingMode: b.meetingMode, meetingUrl: null, location: null, outcome: b.outcome,
    source: b.source, entryPoint: b.entryPoint, refCode: null, designation: b.designation, cancelledAt: b.cancelledAt,
    confirmedResponse: null, participationMode: null,
  }
}

export function slimDashboardSnapshot({ summary: s, schedule: d, storeId }: DashboardSnapshot): DashboardSnapshot {
  return {
    summary: {
      style: s.style, asOf: s.asOf, timeZone: s.timeZone, from: s.from, to: s.to, dateBasis: s.dateBasis, range: s.range,
      metrics: s.metrics, previous: s.previous, items: [], newBookings: s.newBookings.map(slimBooking),
      unconfirmedNewBookingsCount: s.unconfirmedNewBookingsCount, resultId: s.resultId,
    },
    schedule: {
      style: d.style, asOf: d.asOf, timeZone: d.timeZone, range: d.range, display: d.display, calendarView: d.calendarView,
      from: d.from, to: d.to, columns: d.columns, days: d.days, closures: d.closures, availability: d.availability,
      entries: d.entries.map((e) => ({
        id: e.id, kind: e.kind, columnIds: e.columnIds, tableNames: e.tableNames, startsAt: e.startsAt, endsAt: e.endsAt,
        title: e.title, classId: e.classId, booking: e.booking ? slimBooking(e.booking) : null,
      })),
    },
    ...(storeId ? { storeId } : {}),
  }
}
