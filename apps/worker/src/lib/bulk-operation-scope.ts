import type { BroadcastRetryScope, BulkOperationScope, BulkSnapshotScope, WebhookRetryScope } from '@line-crm/shared';

function scopeObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function timestamp(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));
}
function baseScope(value: unknown): value is BulkOperationScope {
  const scope = scopeObject(value);
  return !!scope && timestamp(scope.before) && Number.isSafeInteger(scope.expectedCount)
    && Number(scope.expectedCount) >= 0 && typeof scope.token === 'string' && /^[a-f0-9]{64}$/.test(scope.token);
}
export function snapshotScope(value: unknown): value is BulkSnapshotScope {
  return baseScope(value) && Number.isSafeInteger((value as BulkSnapshotScope).maxRowId)
    && (value as BulkSnapshotScope).maxRowId >= 0;
}
export function webhookRetryScope(value: unknown): value is WebhookRetryScope {
  return snapshotScope(value) && timestamp((value as WebhookRetryScope).since)
    && Date.parse((value as WebhookRetryScope).since) <= Date.parse(value.before);
}
export function broadcastRetryScope(value: unknown): value is BroadcastRetryScope {
  return baseScope(value) && typeof (value as BroadcastRetryScope).includeStopped === 'boolean';
}

export function bulkScopeConflict(currentCount: number) {
  return { success: false as const, code: 'BULK_SCOPE_CHANGED',
    error: '対象が変わりました。画面を読み直してからやり直してください。',
    data: { currentCount } };
}

export function outOfScopeUnsentClaimConflict(currentCount: number, outOfScopeUnsentCount: number) {
  return {
    success: false as const,
    code: 'OUT_OF_SCOPE_UNSENT_CLAIM',
    error: '送信記録と未決着の押さえが食い違う宛先があるため、再送を開始できません。宛先の状態を確認してください。',
    data: { currentCount, outOfScopeUnsentCount },
  };
}
