import { RICH_MENU_NOT_EDIT_SQL } from '@line-crm/db/src/rich-menus/edit-mark.js';
import { validateStampSettings } from './visit-stamps.js';

import type { VisitStampSettings } from '@line-crm/shared';

import {
  StyleError,
  features,
  featureLink,
  questionsForStyle,
} from './style-setup-core.js';
import { profile, profileAnswers, type StyleProfile } from './style-profile.js';
import { readConnectedGoogleProfile, googleOpeningWeek } from './restaurant-google-hours-source.js';
import { GOOGLE_PRIMARY_KEY, googleConnectionPickSql, PROFILE_FOR_CONNECTION_SQL, type PrimaryConnection } from './google-connection-primary.js';
import { accountOpeningHours, openingWeek } from './account-opening-hours.js';
export async function featureReadiness(
  db: D1Database,
  account: string,
  feature: string,
  styleOverride?: import('@line-crm/shared').AccountStyle,
  savedProfile?: StyleProfile | null,
) {
  const p = savedProfile === undefined ? await profile(db, account) : savedProfile,
    answers = profileAnswers(p);
  if (!Object.hasOwn(features, feature))
    throw new StyleError('invalid_feature');
  let configured =
    answers[feature]?.mode === 'configured' &&
    answers[feature]?.value !== false;
  if (feature === 'booking') {
    const selectedStyle = styleOverride ?? p?.style;
    if (selectedStyle === 'restaurant') {
      const stores = (await db.prepare(`SELECT DISTINCT s.id,h.hours_json FROM rt_stores s
        JOIN rt_tables t ON t.store_id=s.id LEFT JOIN rt_opening_hours_settings h ON h.store_id=s.id
        WHERE s.line_account_id=? AND s.status='active' AND t.is_active=1`)
        .bind(account).all<{ id: string; hours_json: string | null }>()).results;
      configured = false;
      if (stores.length) {
        const connections = await db.batch<PrimaryConnection>(stores.map(store =>
          db.prepare(googleConnectionPickSql('c.id, c.status, c.location_name')).bind(store.id, GOOGLE_PRIMARY_KEY)));
        const connected = stores.flatMap((store, index) => {
          const connection = connections[index].results[0];
          return connection?.status === 'connected' && connection.location_name ? [{ store, connection }] : [];
        });
        const snapshots = connected.length ? await db.batch<{ profile_json: string | null; profile_location: string | null }>(
          connected.map(({ store, connection }) => db.prepare(`SELECT profile_json, location_name AS profile_location ${PROFILE_FOR_CONNECTION_SQL}`).bind(store.id, connection.id))) : [];
        const profiles = new Map(connected.map(({ store, connection }, index) =>
          [store.id, readConnectedGoogleProfile(connection, snapshots[index].results[0] ?? null)]));
        for (let index = 0; index < stores.length; index++) {
          const store = stores[index];
          const connection = connections[index].results[0];
          const googleProfile = profiles.get(store.id);
          const week: unknown = connection ? googleProfile && googleOpeningWeek(googleProfile)
            : store.hours_json ? JSON.parse(store.hours_json) : null;
          if (Array.isArray(week) && week.some(day => day && Array.isArray(day.periods) && day.periods.length > 0)) {
            configured = true;
            break;
          }
        }
      }
    } else {
    const hoursSource = await accountOpeningHours(db, account);
    const googleWeek = openingWeek(hoursSource);
    const googleReady = hoursSource.source === 'manual' || !!googleWeek?.some(day => day.intervals.length > 0);
    const sql =
      selectedStyle === 'lesson'
          ? `SELECT 1 FROM events e JOIN event_slots s ON s.event_id=e.id WHERE e.line_account_id=? AND e.is_published=1 AND e.deleted_at IS NULL AND s.deleted_at IS NULL AND s.is_active=1 LIMIT 1`
          : `SELECT 1 FROM menus m JOIN booking_settings b ON b.line_account_id=m.line_account_id JOIN staff_menus sm ON sm.menu_id=m.id AND sm.is_offered=1 JOIN staff s ON s.id=sm.staff_id AND s.line_account_id=m.line_account_id WHERE m.line_account_id=? AND m.is_active=1 AND m.deleted_at IS NULL AND s.is_active=1 AND s.deleted_at IS NULL ${hoursSource.source === 'manual' ? 'AND b.business_hours_configured=1' : ''} LIMIT 1`;
    configured = googleReady && !!(await db.prepare(sql).bind(account).first());
    }
  }
  if(feature==='tickets')configured=!!await db.prepare("SELECT 1 FROM booking_pass_plans WHERE line_account_id=? AND status='on_sale' LIMIT 1").bind(account).first();
  if (feature === 'stamps') {
    const cards = (
      await db
        .prepare(
          `SELECT c.settings_json FROM visit_stamp_cards c JOIN visit_stamp_card_accounts ca ON ca.card_id=c.id WHERE ca.line_account_id=? AND c.is_current=1 AND c.active=1`,
        )
        .bind(account)
        .all<{ settings_json: string }>()
    ).results;
    configured = cards.some((card) => {
      try {
        validateStampSettings(
          JSON.parse(card.settings_json) as VisitStampSettings,
        );
        return true;
      } catch {
        return false;
      }
    });
  }

  return {
    feature,
    ready: configured,
    state: configured ? 'ready' : 'preparing',
    message: configured ? null : '現在準備中です',
    ...featureLink(feature),
  };
}
export async function styleWarnings(db: D1Database, account: string, savedProfile?: StyleProfile | null) {
  const p = savedProfile === undefined ? await profile(db, account) : savedProfile,
    answers = profileAnswers(p);
  const areas = (
    await db
      .prepare(
        `SELECT a.id,a.label,a.intent,a.action_data,a.template_id,a.form_id,g.id groupId FROM rich_menu_areas a JOIN rich_menu_pages p ON p.id=a.page_id JOIN rich_menu_groups g ON g.id=p.group_id WHERE g.account_id=? AND ${RICH_MENU_NOT_EDIT_SQL('g.id')}`,
      )
      .bind(account)
      .all<{
        id: string;
        label: string;
        intent: string;
        action_data: string;
        template_id: string | null;
        form_id: string | null;
        groupId: string;
      }>()
  ).results;
  const warnings = [];
  const areaFeature = (area: typeof areas[number]) => {
    const text = [area.label, area.intent, area.action_data].join(' ');
    return /stamp|ポイント|スタンプ/.test(text)
      ? 'stamps'
      : /ticket|回数券/.test(text)
        ? 'tickets'
        : /coupon|クーポン/.test(text)
          ? 'coupons'
          : /booking|予約/.test(text)
            ? 'booking'
            : null;
  };
  const requested = [...new Set(areas.map(areaFeature).filter((feature) => feature !== null))];
  const readiness = new Map(await Promise.all(requested.map(async feature =>
    [feature, await featureReadiness(db, account, feature, undefined, p)] as const)));
  for (const area of areas) {
    const feature = areaFeature(area);
    if (feature && !readiness.get(feature)!.ready)
      warnings.push({
        feature,
        areaId: area.id,
        groupId: area.groupId,
        ...featureLink(feature),
        customerState: 'preparing',
      });
  }
  return {
    count: warnings.length,
    items: warnings,
    pending: questionsForStyle(p?.style ?? 'standard')
      .filter((k) => !answers[k] || answers[k].mode === 'later')
      .map((key) => ({
        key,
        ...featureLink(key),
        mode: answers[key]?.mode ?? 'later',
      })),
    manual: questionsForStyle(p?.style ?? 'standard')
      .filter((k) => answers[k]?.mode === 'manual')
      .map((key) => ({ key, ...featureLink(key) })),
  };
}
