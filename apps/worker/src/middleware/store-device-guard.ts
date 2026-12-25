import { isStoreDeviceAccess } from '@line-crm/shared';
import type { Context } from 'hono';
import type { Env } from '../worker-env.js';
import type { AuthenticatedStaff } from './auth/principal/auth.js';
import { isOutputRequest } from './output-request.js';

/**
 * 店舗の共用端末アカウントに対する API 上限境界。
 *
 * 通常の authMiddleware・role-guard・店舗スコープ検査は一切緩めず、
 * `store.device` の印を持つアカウントに対してのみ、端末で扱う操作以外
 * （デリバリー・API鍵発行・設定・配信・名簿・売上・CSV書き出し等）を 403 で遮断する。
 */
export function isStoreDeviceStaff(staff: AuthenticatedStaff | null | undefined): boolean {
  return isStoreDeviceAccess(staff);
}

export function isStoreDeviceContext(c: Pick<Context<Env>, 'get'>): boolean {
  return isStoreDeviceStaff(c.get('staff'));
}

const STORE_DEVICE_ALLOWED_EXACT: ReadonlyArray<readonly [method: string, path: string]> = [
  ['GET', '/api/auth/session'],
  ['POST', '/api/auth/logout'],
  ['GET', '/api/staff/me'],
  ['GET', '/api/staff'],
  ['GET', '/api/tenants/me'],
  ['GET', '/api/capabilities'],
  ['GET', '/api/error-messages'],
  ['POST', '/api/client-errors'],
  ['GET', '/api/me/presence'],
  ['PUT', '/api/me/presence'],
  ['GET', '/api/line-accounts'],
  ['GET', '/api/line-accounts/profile-pictures'],
  ['GET', '/api/line-accounts/summary'],
  ['GET', '/api/line-account-folders'],
  ['GET', '/api/settings/features/visibility'],
  ['GET', '/api/settings/company'],
  ['GET', '/api/restaurant-test/stores'],
  ['GET', '/api/restaurant-test/store-context'],
  ['GET', '/api/restaurant-test/terms-agreement'],
  ['POST', '/api/restaurant-test/stores/selection/clear'],
  ['GET', '/api/restaurant-test/snapshot'],
  ['GET', '/api/restaurant-test/board'],
  ['GET', '/api/restaurant-test/reservations/day'],
  ['GET', '/api/restaurant-test/reservations/operator-verify'],
  ['POST', '/api/restaurant-test/reservations/manual'],
  ['POST', '/api/restaurant-test/reservations/walk-in'],
  ['POST', '/api/restaurant-test/reservations/holds'],
  ['GET', '/api/restaurant-test/seat-waitlist'],
  ['POST', '/api/restaurant-test/seat-waitlist'],
  ['GET', '/api/restaurant-test/external-links'],
  ['GET', '/api/restaurant-test/opening-hours'],
  ['GET', '/api/restaurant-test/availability'],
  ['GET', '/api/restaurant-test/channel-close-tasks'],
  ['GET', '/api/restaurant-test/customers/search'],
  ['GET', '/api/restaurant-test/customers/history'],
  ['GET', '/api/restaurant-test/floors'],
  ['POST', '/api/dashboard/style/new-bookings/acknowledgements'],
  ['GET', '/api/visit-stamps/cards'],
  ['GET', '/api/coupons/stats'],
];

const STORE_DEVICE_ALLOWED_PATTERNS: ReadonlyArray<readonly [method: string, pattern: RegExp]> = [
  ['GET', /^\/api\/line-accounts\/[^/]+\/follower-import$/],
  ['POST', /^\/api\/restaurant-test\/stores\/[^/]+\/select$/],
  ['GET', /^\/api\/restaurant-test\/reservations\/[^/]+(?:\/confirmations)?$/],
  ['PATCH', /^\/api\/restaurant-test\/reservations\/[^/]+$/],
  ['POST', /^\/api\/restaurant-test\/reservations\/[^/]+\/(?:attendance|visit|reveal-phone)$/],
  ['DELETE', /^\/api\/restaurant-test\/reservations\/[^/]+\/visit$/],
  ['DELETE', /^\/api\/restaurant-test\/seat-waitlist\/[^/]+$/],
  ['POST', /^\/api\/restaurant-test\/seat-waitlist\/[^/]+\/convert$/],
  ['GET', /^\/api\/restaurant-test\/external-links\/[^/]+$/],
  ['POST', /^\/api\/restaurant-test\/channel-close-tasks\/[^/]+\/(?:opened|done)$/],
  ['POST', /^\/api\/dashboard\/style\/new-bookings\/acknowledgements\/[^/]+\/undo$/],
  ['DELETE', /^\/api\/dashboard\/style\/new-bookings\/acknowledgements\/[^/]+\/undo$/],
  ['GET', /^\/api\/visit-stamps\/cards\/[^/]+\/(?:wallet|current)$/],
  ['POST', /^\/api\/visit-stamps\/cards\/[^/]+\/(?:grants|staff-qr)$/],
  ['POST', /^\/api\/visit-stamps\/entries\/[^/]+\/reverse$/],
  ['GET', /^\/api\/visit-stamps\/staff-qr\/[^/]+$/],
  ['DELETE', /^\/api\/visit-stamps\/staff-qr\/[^/]+$/],
  ['GET', /^\/api\/coupons\/[^/]+\/redemptions$/],
  ['POST', /^\/api\/coupons\/[^/]+\/redemptions\/[^/]+\/revoke$/],
];

export function isAllowedForStoreDevice(method: string, path: string, format?: string): boolean {
  const upper = method.toUpperCase();
  if (isOutputRequest(path, format, upper)) return false;
  if (path === '/api/restaurant-test/delivery' || path.startsWith('/api/restaurant-test/delivery/')) {
    return false;
  }
  if (path === '/api/auth/api-key' || path.startsWith('/api/auth/api-key/')) {
    return false;
  }
  if (path === '/api/restaurant-test/payments' || path.startsWith('/api/restaurant-test/payments/')) {
    return false;
  }
  if (/^\/api\/restaurant-test\/menus\/[^/]+\/payment(?:\/|$)/.test(path)) {
    return false;
  }
  if (/^\/api\/visit-stamps\/visits\/[^/]+\/[^/]+\/checkout(?:\/|$)/.test(path)) {
    return false;
  }
  if (STORE_DEVICE_ALLOWED_EXACT.some(([m, p]) => m === upper && p === path)) {
    return true;
  }
  return STORE_DEVICE_ALLOWED_PATTERNS.some(([m, pattern]) => m === upper && pattern.test(path));
}

export function isForbiddenForStoreDevice(method: string, path: string, format?: string): boolean {
  return !isAllowedForStoreDevice(method, path, format);
}
