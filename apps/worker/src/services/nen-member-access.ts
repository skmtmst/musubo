import { getAccountSetting } from '@line-crm/db';
import { specializedCatalog, SPECIALIZED_CATALOG_KEY } from '../routes/feature-settings-definition-is-toggleable.js';

/** 会員の専用機能登録。未保存の旧アカウントは設定画面と同じ既定値を使う。 */
export async function hasNenMemberAccess(db: D1Database, accountId: string): Promise<boolean> {
  return specializedCatalog(await getAccountSetting(db, accountId, SPECIALIZED_CATALOG_KEY)).includes('ec_commerce');
}

export function isNenMemberPath(path: string): boolean {
  return /^\/api\/nen\/(?:members|rank-settings|lifetime-milestones)(?:\/|$)/.test(path);
}
