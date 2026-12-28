import { canStoreDeviceCancelCheckoutOperation, isStoreDeviceAccess } from '@line-crm/shared';
import type { Context } from 'hono';
import type { Env } from '../worker-env.js';
import type { AuthenticatedStaff } from './auth/principal/auth.js';
import { isOutputRequest } from './output-request.js';

/**
 * 店舗の共用端末アカウントに対する API 上限境界。
 *
 * 通常の authMiddleware・role-guard・店舗スコープ検査は一切緩めず、
 * `store.device` の印を持つアカウントに対してのみ、現在の店舗用 iPad 画面が実際に呼ぶ最小限の口だけを許可し、
 * それ以外（snapshot・全体履歴・既読・デリバリー・API鍵・設定・配信・名簿・売上・CSV書き出し等）は 403 で遮断する。
 * 許可された業務更新口はすべて担当者の検証（requireStoreDeviceOperatorIfDevice）を必須とする。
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
  ['GET', '/api/line-accounts'],
  ['GET', '/api/settings/features/visibility'],
  ['GET', '/api/restaurant-test/stores'],
  ['GET', '/api/restaurant-test/store-context'],
  ['GET', '/api/restaurant-test/reservations/ledger'],
  ['GET', '/api/restaurant-test/reservations/day'],
  ['GET', '/api/restaurant-test/reservations/operator-verify'],
  ['GET', '/api/restaurant-test/reservations/checkout-customers'],
  ['GET', '/api/restaurant-test/reservations/customer-coupons'],
  ['GET', '/api/restaurant-test/reservations/customer-passes'],
  ['POST', '/api/restaurant-test/reservations/manual'],
  ['POST', '/api/restaurant-test/reservations/walk-in'],
  ['GET', '/api/restaurant-test/opening-hours'],
  ['GET', '/api/restaurant-test/availability'],
  ['GET', '/api/restaurant-test/customers/search'],
  ['GET', '/api/restaurant-test/customers/history'],
  ['GET', '/api/restaurant-test/floors'],
  ['GET', '/api/visit-stamps/cards'],
];

const STORE_DEVICE_ALLOWED_PATTERNS: ReadonlyArray<readonly [method: string, pattern: RegExp]> = [
  ['POST', /^\/api\/restaurant-test\/reservations\/customer-passes\/[^/]+\/use$/],
  ['POST', /^\/api\/restaurant-test\/reservations\/customer-passes\/[^/]+\/operations\/[^/]+\/reverse$/],
  ['GET', /^\/api\/restaurant-test\/reservations\/[^/]+$/],
  ['PATCH', /^\/api\/restaurant-test\/reservations\/[^/]+$/],
  ['POST', /^\/api\/restaurant-test\/reservations\/[^/]+\/(?:attendance|reveal-phone)$/],
  ['POST', /^\/api\/restaurant-test\/reservations\/customer-coupons\/[^/]+\/use$/],
  ['GET', /^\/api\/visit-stamps\/cards\/[^/]+\/(?:wallet|current|issues|operations\/[^/]+)$/],
  ['POST', /^\/api\/visit-stamps\/cards\/[^/]+\/(?:grants|staff-qr|operations\/[^/]+\/resume)$/],
  ['GET', /^\/api\/visit-stamps\/staff-qr\/[^/]+$/],
  ['DELETE', /^\/api\/visit-stamps\/staff-qr\/[^/]+$/],
];

const STORE_DEVICE_CANCEL_PATTERNS: ReadonlyArray<readonly [method: string, pattern: RegExp]> = [
  ['POST', /^\/api\/visit-stamps\/entries\/[^/]+\/reverse$/],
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
  if (STORE_DEVICE_ALLOWED_PATTERNS.some(([m, pattern]) => m === upper && pattern.test(path))) {
    return true;
  }
  if (
    canStoreDeviceCancelCheckoutOperation()
    && STORE_DEVICE_CANCEL_PATTERNS.some(([m, pattern]) => m === upper && pattern.test(path))
  ) {
    return true;
  }
  return false;
}

export function isForbiddenForStoreDevice(method: string, path: string, format?: string): boolean {
  return !isAllowedForStoreDevice(method, path, format);
}
