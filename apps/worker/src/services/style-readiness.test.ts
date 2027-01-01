import { validateStampSettings } from './visit-stamps.js';

import type { VisitStampSettings } from '@line-crm/shared';

import {
  StyleError,
  features,
  featureLink,
  questionsForStyle,
} from './style-setup-core.js';
import { profile, profileAnswers } from './style-profile.js';
import { connectedGoogleProfile, googleOpeningWeek } from './restaurant-google-hours-source.js';
import { primaryGoogleConnection } from './google-connection-primary.js';
import { accountOpeningHours, openingWeek } from './account-opening-hours.js';
async function featureReadiness(
  db: D1Database,
  account: string,
  feature: string,
  styleOverride?: import('@line-crm/shared').AccountStyle,
) {
  const p = await profile(db, account),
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
      for (const store of stores) {
        const connection = await primaryGoogleConnection(db, store.id);
        const googleProfile = connection ? await connectedGoogleProfile(db, store.id, connection.id) : null;
        const week: unknown = connection ? googleProfile && googleOpeningWeek(googleProfile)
          : store.hours_json ? JSON.parse(store.hours_json) : null;
        if (Array.isArray(week) && week.some(day => day && Array.isArray(day.periods) && day.periods.length > 0)) {
          configured = true;
          break;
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
async function referenceWarnings(db: D1Database, account: string) {
  const p = await profile(db, account),
    answers = profileAnswers(p);
  const areas = (
    await db
      .prepare(
        `SELECT a.id,a.label,a.intent,a.action_data,a.template_id,a.form_id,g.id groupId FROM rich_menu_areas a JOIN rich_menu_pages p ON p.id=a.page_id JOIN rich_menu_groups g ON g.id=p.group_id WHERE g.account_id=?`,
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
  for (const area of areas) {
    const text = [area.label, area.intent, area.action_data].join(' ');
    const feature = /stamp|ポイント|スタンプ/.test(text)
      ? 'stamps'
      : /ticket|回数券/.test(text)
        ? 'tickets'
        : /coupon|クーポン/.test(text)
          ? 'coupons'
          : /booking|予約/.test(text)
            ? 'booking'
            : null;
    if (feature && !(await featureReadiness(db, account, feature)).ready)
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

import { afterEach, expect, test } from 'vitest';
import { createTestD1 } from '../test-utils/d1-sqlite.js';
import { styleWarnings as warnings } from './style-readiness.js';
import { initializeAccountStyle } from './style-setup.js';
const fixtures: ReturnType<typeof createTestD1>[] = [];
afterEach(() => { for (const fixture of fixtures) fixture.raw.close(); fixtures.length = 0; });
for (const style of ['restaurant','salon','lesson','consult','hotel','standard'] as const) {
  for (const configured of [false, true]) test(`${style}: 準備状態 ${configured} の注意の内容と順番`, async () => {
    const fixture = createTestD1(); fixtures.push(fixture);
    const { db, raw } = fixture;
    raw.exec(`INSERT INTO tenants(id,name) VALUES('tenant','本部');
      INSERT INTO line_accounts(id,tenant_id,channel_id,name,channel_access_token,channel_secret) VALUES('a','tenant','a','店','token','secret');
      INSERT INTO staff_members(id,name,role,api_key,tenant_id) VALUES('owner','店長','owner','key','tenant');`);
    await initializeAccountStyle(db, 'a', 'tenant', 'owner');
    raw.prepare('UPDATE account_styles SET style=?,answers_json=? WHERE line_account_id=?').run(style, JSON.stringify({ coupons:{mode:configured?'configured':'later'},payment:{mode:'manual'} }), 'a');
    raw.exec(`INSERT INTO rich_menu_groups(id,account_id,name,chat_bar_text,size) VALUES('rm','a','メニュー','メニュー','large');
      INSERT INTO rich_menu_pages(id,group_id,order_index,name,alias_id) VALUES('page','rm',0,'ページ','alias');
      INSERT INTO rt_organizations(id,account_id,name) VALUES('org','a','店');`);
    for (let i = 0; i < 12; i++) {
      raw.prepare("INSERT INTO rich_menu_areas(id,page_id,bounds_x,bounds_y,bounds_width,bounds_height,action_type,action_data,label) VALUES(?,'page',0,0,100,100,'message',?,?)").run(`area${i}`,['スタンプ','回数券','クーポン','予約'][i%4],['スタンプ','回数券','クーポン','予約'][i%4]);
      if (i === 0) raw.prepare("INSERT INTO rt_stores(id,organization_id,line_account_id,name,code) VALUES(?,'org','a','店',?)").run(`store${i}`,`S${i}`);
      if (i === 0) raw.prepare("INSERT INTO rt_tables(id,store_id,code,label,seat_type,max_capacity) VALUES(?,?,'T','卓','table',4)").run(`table${i}`,`store${i}`);
      if (configured && i === 0) raw.prepare("INSERT INTO rt_opening_hours_settings(store_id,updated_by,hours_json) VALUES(?,'owner',?)").run(`store${i}`,JSON.stringify([{weekday:4,periods:[{opensAt:'09:00',closesAt:'18:00'}]}]));
    }
    if (configured) {
      raw.exec(`INSERT INTO booking_settings(id,line_account_id,business_hours_configured) VALUES('settings','a',1);
        INSERT INTO staff(id,line_account_id,name,display_name,is_active) VALUES('s','a','担当','担当',1);
        INSERT INTO menus(id,line_account_id,name,duration_minutes,base_price) VALUES('m','a','予約',30,0);
        INSERT INTO staff_menus(staff_id,menu_id,is_offered) VALUES('s','m',1);
        INSERT INTO events(id,line_account_id,name,is_published) VALUES('e','a','教室',1);
        INSERT INTO event_slots(id,event_id,starts_at,ends_at,capacity,is_active) VALUES('slot','e','2030-01-10T01:00:00Z','2030-01-10T02:00:00Z',10,1);
        INSERT INTO booking_pass_plans(id,line_account_id,kind,name,price,count,valid_days,target_scope_json,status,created_by,created_at,idempotency_key,request_json)
          VALUES('plan','a','ticket','回数券',0,3,365,'[]','on_sale','owner','2026-01-01','key','{}');`);
      raw.prepare("INSERT INTO visit_stamp_cards(id,tenant_id,name,settings_json,active) VALUES('card','tenant','カード',?,1)").run(JSON.stringify({mode:'visit',amountUnit:1000,maxPerVisit:10,firstVisitBonus:0,expiryMonths:6,timezone:'Asia/Tokyo',multipliers:[],rankMultipliers:[],rewards:[{id:'reward',name:'特典',stamps:10}]}));
      raw.exec("INSERT INTO visit_stamp_card_accounts(card_id,line_account_id) VALUES('card','a')");
    }
    if (style === 'restaurant' && configured) {
      raw.exec("INSERT INTO rt_google_connections(id,store_id,line_account_id,location_name,status) VALUES('google','store0','a','accounts/1/locations/1','connected')");
      raw.prepare("INSERT INTO rt_google_profiles(store_id,connection_id,location_name,profile_json,fingerprint,fetched_at) VALUES('store0','google','accounts/1/locations/1',?,'fp','2026-01-01')").run(JSON.stringify({profile:{name:'locations/1',regularHoursKnown:true,regularHours:{THURSDAY:[{open:'09:00',close:'18:00'}]},specialHours:[],openStatus:'OPEN'}}));
    }
    const expected = await referenceWarnings(db, 'a');
    expect(expected.count).toBe(configured ? 0 : 12);
    expect(await warnings(db, 'a')).toEqual(expected);
    // 各非同期往復の依存する深さと、同時実行数を数える。
    let depth = 0, peak = 0, wave = 0;
    let queue: Array<() => void> = [];
    const invoke = <T,>(fn: () => Promise<T>): Promise<T> => new Promise((resolve, reject) => {
      queue.push(() => { void fn().then(resolve, reject); });
      if (queue.length === 1) setTimeout(() => {
        const pending = queue; queue = [];
        wave++; depth = Math.max(depth, wave); peak = Math.max(peak, pending.length);
        pending.forEach(run => run());
      }, 0);
    });
    const wrap = (statement: D1PreparedStatement): D1PreparedStatement => new Proxy(statement, { get(target, key) {
      if (key === 'bind') return (...args: unknown[]) => wrap(target.bind(...args));
      if (key === 'first' || key === 'all') return (...args: never[]) => invoke(() => (target[key] as Function).apply(target,args));
      return Reflect.get(target,key);
    }});
    const measured = new Proxy(db, { get(target,key) {
      if (key === 'prepare') return (sql: string) => wrap(target.prepare(sql));
      if (key === 'batch') return (statements: D1PreparedStatement[]) => invoke(() => target.batch(statements));
      return Reflect.get(target,key);
    }});
    expect(await warnings(measured, 'a')).toEqual(expected);
    expect(depth).toBeLessThanOrEqual(8);
    expect(peak).toBeLessThanOrEqual(6);
    console.info(`${style} configured=${configured}: stages=${depth}, concurrency=${peak}`);
    const calls = wave;
    raw.exec("INSERT INTO rich_menu_areas(id,page_id,bounds_x,bounds_y,bounds_width,bounds_height,action_type,action_data,label) VALUES('extra','page',0,0,100,100,'message','予約','予約')");
    wave=0; depth=0;
    await warnings(measured,'a');
    expect(wave).toBe(calls);
  });
}
