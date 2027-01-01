import type { RestaurantChannelCloseTask, RestaurantOpeningDay } from '@line-crm/shared'
import type { RestaurantMenuItem, RestaurantReservation, RestaurantRotation, RestaurantSnapshot, RestaurantStore } from '@/lib/restaurant-test-api'
import type { StoreMedium } from './use-store-today'

/*
 * 「今日のお店」の前回の表示として、この端末に残す分だけを選ぶ。
 * 時間と卓の盤・数・枠を閉じる知らせに要る物だけを残し、アレルギー（本人・友だち情報・コースの品目）、
 * 電話番号、LINE の ID、要望、店内メモ、食事の情報、担当者や口コミの一覧は残さない。
 * 残していない物を「無い」と読ませないよう、前回の予約からはアレルギーを数えず、詳しい内容も開かない。
 */
export type StoreTodaySnapshot = { snapshot: RestaurantSnapshot; storeId: string; today: RestaurantReservation[] | null; rotation: RestaurantRotation | null; media: StoreMedium[] | null; closeTasks: RestaurantChannelCloseTask[] | null; hours: RestaurantOpeningDay[] | null }

const slimStore = (s: RestaurantStore): RestaurantStore => ({
  id: s.id, organization_id: s.organization_id, name: s.name, code: s.code, area: s.area, capacity: s.capacity, timezone: s.timezone,
  status: s.status, line_status: s.line_status, google_status: s.google_status, line_account_id: s.line_account_id, line_account_name: s.line_account_name,
})

const slimCourse = (m: RestaurantMenuItem): RestaurantMenuItem => ({
  id: m.id, store_id: m.store_id, kind: m.kind, name: m.name, price: m.price, confirmation_revision: m.confirmation_revision,
  tax_mode: m.tax_mode, allergens_json: '', service_periods_json: m.service_periods_json, duration_minutes: m.duration_minutes, status: m.status,
})

const slimReservation = (r: RestaurantReservation): RestaurantReservation => ({
  id: r.id, store_id: r.store_id, store_name: r.store_name, source: r.source, entry_point: r.entry_point, external_id: null,
  customer_name: r.customer_name, customer_phone: null, line_uid: null, guest_count: r.guest_count, starts_at: r.starts_at, ends_at: r.ends_at,
  table_id: r.table_id, table_label: r.table_label, table_ids_json: r.table_ids_json, course_id: r.course_id, course_name: r.course_name,
  status: r.status, allergy_note: null, note: null, arrived_at: r.arrived_at, departed_at: r.departed_at, checkout_amount: r.checkout_amount,
  hold_expires_at: r.hold_expires_at, customer_version: r.customer_version, confirmation_revision: r.confirmation_revision, sync_direction: r.sync_direction,
})

export function slimStoreTodaySnapshot(full: StoreTodaySnapshot): StoreTodaySnapshot {
  const { snapshot: s, storeId } = full
  const mine = <T extends { store_id: string }>(rows: T[] | undefined) => (rows ?? []).filter((row) => row.store_id === storeId)
  return {
    storeId,
    snapshot: {
      environment: s.environment, integrationPolicy: s.integrationPolicy, organization: null,
      stores: s.stores.filter((store) => store.id === storeId).map(slimStore), tables: mine(s.tables), menuItems: mine(s.menuItems).map(slimCourse),
      memberships: [], approvals: [], reservations: [], reservationTotal: 0, inventory: [], connectors: [], reviews: [], posts: [], lineFlows: [],
    },
    today: full.today?.map(slimReservation) ?? null,
    rotation: full.rotation, media: full.media, closeTasks: full.closeTasks, hours: full.hours,
  }
}
