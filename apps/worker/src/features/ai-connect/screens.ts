import { AI_SCREENS, type AiScreen } from '@line-crm/shared';
import { accountFeatureIsEnabled } from '../../services/feature-enforcement.js';

/** 飲食店の画面を持つ店かどうか。 */
async function storeKind(db: D1Database, accountId: string): Promise<'restaurant' | 'booking'> {
  const store = await db.prepare("SELECT 1 FROM rt_stores WHERE line_account_id=? AND status='active'").bind(accountId).first();
  return store ? 'restaurant' : 'booking';
}

/** この店で今使える画面だけ。機能設定でオフの画面は、AI にも見せない。 */
export async function availableScreens(db: D1Database, accountId: string): Promise<AiScreen[]> {
  const kind = await storeKind(db, accountId);
  const candidates = AI_SCREENS.filter((screen) => !screen.store || screen.store === kind);
  const features = [...new Set(candidates.map((screen) => screen.featureId))];
  const enabled = await Promise.all(features.map((featureId) => accountFeatureIsEnabled(db, accountId, featureId)));
  const usable = new Set(features.filter((_, index) => enabled[index]));
  return candidates.filter((screen) => usable.has(screen.featureId));
}
