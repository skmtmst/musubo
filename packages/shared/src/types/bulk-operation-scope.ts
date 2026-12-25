/** 一覧取得時の対象を、サーバーが再確認するための情報。 */
export interface BulkOperationScope {
  before: string;
  expectedCount: number;
  token: string;
}

export interface BulkSnapshotScope extends BulkOperationScope {
  maxRowId: number;
}

export interface WebhookRetryScope extends BulkSnapshotScope {
  since: string;
}

export interface BroadcastRetryScope extends BulkOperationScope {
  includeStopped: boolean;
}

export interface BroadcastRetryBreakdown {
  rateLimited: number;
  stopped: number;
  interpolation: number;
  /** クーポンが公開されておらず、送る前に見送った人数。 */
  coupon: number;
  unsent: number;
}

export interface BroadcastRetryScopeSnapshot {
  version: number;
  retryableCount: number;
  inactiveAccountCount: number;
  outOfScopeUnsentCount: number;
  retryBreakdown: BroadcastRetryBreakdown;
  retryScopes: {
    all: BroadcastRetryScope;
    withoutStopped: BroadcastRetryScope;
  };
}
