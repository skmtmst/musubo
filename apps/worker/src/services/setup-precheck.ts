import { getVersionedAccountSetting } from '@line-crm/db';
import { readSetupPrecheck, type SetupPrecheckAnswers } from '@line-crm/shared';

export const SETUP_PRECHECK_SETTING_KEY = 'guide.setup_precheck_v1';

/** まだ答えていない店は answers が null（版は0）。壊れた値も「答えていない」と読む。 */
export async function accountSetupPrecheck(db: D1Database, accountId: string): Promise<{ version: number; answers: SetupPrecheckAnswers | null }> {
  const setting = await getVersionedAccountSetting<unknown>(db, accountId, SETUP_PRECHECK_SETTING_KEY);
  return { version: setting?.version ?? 0, answers: setting ? readSetupPrecheck(setting.data) : null };
}
