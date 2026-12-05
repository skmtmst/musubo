import { resolveCommonVarValuesAt, type CommonVarResolution } from '@line-crm/db';
import { accountOpeningHours, openingWeek, shiftCalendarDate } from './account-opening-hours.js';

export interface MusuboCommonVarsWithSource {
  resolution: CommonVarResolution;
  googleSourcedKeys: string[];
}

/** 営業時間の解決と「Google連携由来か」の判定を同じ1回の読み込みで確定させる。 */
export async function resolveMusuboCommonVarsWithSourceAt(
  db: D1Database, accountId: string, keys: string[], executionAt: string,
): Promise<MusuboCommonVarsWithSource> {
  const resolved = await resolveCommonVarValuesAt(db, accountId, keys, executionAt);
  if (!keys.includes('business_hours')) return { resolution: resolved, googleSourcedKeys: [] };
  const state = await accountOpeningHours(db, accountId);
  if (state.source === 'manual') return { resolution: resolved, googleSourcedKeys: [] };
  const googleSourcedKeys = ['business_hours'];
  if (!resolved.ok) return { resolution: resolved, googleSourcedKeys };
  if (state.source === 'google_unavailable') {
    return { resolution: { ok: false, failures: [{ varKey: 'business_hours', reason: 'missing' }] }, googleSourcedKeys };
  }
  const week = openingWeek(state);
  if (!week) {
    return { resolution: { ok: false, failures: [{ varKey: 'business_hours', reason: 'missing' }] }, googleSourcedKeys };
  }
  const weekdays = ['日', '月', '火', '水', '木', '金', '土'];
  const lines = week.map(day => `${weekdays[day.weekday]}：${day.intervals.length
    ? day.intervals.map(interval => `${interval.start}〜${interval.end}`).join('、') : '休業'}`);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(executionAt));
  const until = shiftCalendarDate(today, 30);
  const specials = state.profile.specialHours.filter(day => today <= day.date && day.date <= until)
    .sort((a, b) => a.date.localeCompare(b.date))
    .map(day => `${day.date}：${day.closed ? '休業' : day.periods.map(period => `${period.open}〜${period.close}`).join('、')}`);
  const value = [...lines, ...specials].join('\n');
  return {
    resolution: {
      ok: true,
      values: { ...resolved.values, business_hours: value },
      entries: resolved.entries.map(entry => entry.varKey === 'business_hours' ? { ...entry, value } : entry),
    },
    googleSourcedKeys,
  };
}

/** Existing business_hours common variables keep their identity/version for send snapshots; Google supplies their text. */
export async function resolveMusuboCommonVarsAt(
  db: D1Database, accountId: string, keys: string[], executionAt: string,
): ReturnType<typeof resolveCommonVarValuesAt> {
  return (await resolveMusuboCommonVarsWithSourceAt(db, accountId, keys, executionAt)).resolution;
}
