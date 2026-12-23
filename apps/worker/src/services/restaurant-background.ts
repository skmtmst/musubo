import type { Context } from 'hono';
import type { Env } from '../worker-env.js';
import { logger } from '@line-crm/shared/server';

/** 保存済みのキューを応答後も回収する。失敗・中断した分は既存の定期処理で再試行する。 */
export async function restaurantBackground(c: Context<Env>, work: () => Promise<void>): Promise<void> {
  let execution: ExecutionContext;
  try { execution = c.executionCtx; }
  catch {
    // 実行コンテキストのない直接呼出しでも、開始した処理を放置しない。
    await work();
    return;
  }
  execution.waitUntil(work().catch(() => { logger.error('restaurant_write.background_failed'); }));
}
