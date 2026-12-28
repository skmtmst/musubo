import type { Context, MiddlewareHandler } from 'hono';
import { getAgencyByStaffId, getStaffById, type AgencyWithState } from '@line-crm/db';
import type { Env } from '../worker-env.js';

const AGENCY_API = '/api/agency/';

/** 代理店の画面のAPI。店の権限では判断せず、下の requireAgency が必ず確かめる。 */
export const isAgencyApiPath = (path: string): boolean => path.startsWith(AGENCY_API);

/** 代理店としてだけ招待した人が使える口。店・統括・運営のAPIは、ここに無いものを全部止める。 */
export function isAllowedForAgencyOnly(method: string, path: string): boolean {
  return isAgencyApiPath(path) || (method.toUpperCase() === 'GET' && path === '/api/auth/session')
    || (method.toUpperCase() === 'POST' && path === '/api/auth/logout');
}

/** 本人の代理店だけを返す。ログイン・二段階認証・招待の完了がそろった人だけを通す。 */
export async function agencyForRequest(c: Context<Env>): Promise<AgencyWithState | null> {
  const staff = c.get('staff');
  if (!staff || staff.credential !== 'session' || c.get('impersonation')) return null;
  const [agency, row] = await Promise.all([getAgencyByStaffId(c.env.DB, staff.id), getStaffById(c.env.DB, staff.id)]);
  if (!agency?.invite_accepted_at || !row?.is_active || !row.totp_enabled_at) return null;
  return agency;
}

export function requireAgency(): MiddlewareHandler<Env> {
  return async (c, next) => {
    const agency = await agencyForRequest(c);
    if (!agency) return c.json({ success: false, error: '代理店の画面を使う権限がありません', code: 'not_agency' }, 403);
    c.set('agency', agency);
    c.header('Cache-Control', 'private, no-store');
    return next();
  };
}
