// Node-based Worker tests can supply bindings without loading the Workers runtime.
export const env: Record<string, string | undefined> = {
  // 合成データのテスト専用。本番の鍵やfallbackではない。
  CUSTOMER_DELETION_HMAC_SECRET: 'test-only-hmac-secret-not-for-deployment-0001',
};

export abstract class WorkflowEntrypoint<Bindings = unknown> {
  constructor(protected ctx: ExecutionContext, protected env: Bindings) {}
}
