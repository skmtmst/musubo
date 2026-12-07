import { countBannerLineAccounts } from '@line-crm/db';
import type { Entitlements, ImageLimitBasis } from './billing-plans.js';

export interface BannerMonthlyLimit {
  /** 統括全体で今月作れる枚数。 */
  limit: number;
  basis: ImageLimitBasis;
  /** 上限に数えたLINEアカウント数。アカウント数で決まらない統括は null。 */
  accountCount: number | null;
}

/**
 * 統括のバナー生成の月間上限。契約中はLINEアカウント1個ぶんの枚数にアカウント数を掛ける。
 * アカウント数は呼ばれた時点の数を読むので、月の途中の増減はすぐ上限に出る。
 */
export async function resolveBannerMonthlyLimit(
  db: D1Database,
  tenantId: string,
  entitlements: Pick<Entitlements, 'canGenerate' | 'monthlyImages' | 'imageLimitBasis'>,
): Promise<BannerMonthlyLimit> {
  const basis = entitlements.imageLimitBasis;
  if (basis !== 'accounts' || !entitlements.canGenerate) {
    return { limit: entitlements.monthlyImages, basis, accountCount: null };
  }
  const accountCount = Math.max(1, await countBannerLineAccounts(db, tenantId));
  return { limit: entitlements.monthlyImages * accountCount, basis, accountCount };
}
