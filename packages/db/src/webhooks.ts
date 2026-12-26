// Public entry point. Implementation is organized by responsibility.
export type { WebhookInteractionFailureReason } from './webhook-failure-types.js';
export {
  WEBHOOK_SECRET_MIN_LENGTH,
  KNOWN_OUTGOING_EVENT_TYPES,
  isKnownOutgoingEventType,
  createWebhookInteraction,
  finishWebhookInteraction,
  getWebhookInteractionById,
  claimWebhookInteractionRetry,
  restoreWebhookInteractionFailure,
  claimWebhookInteractionRetryAndInsert,
  deletePendingWebhookInteraction,
  markStalePendingWebhookInteractions,
  markFailedInteractionsRetried,
  hasSucceededInteractionForKey,
  listWebhookInteractions,
  listFailedWebhookInteractionsForRetry,
  countFailedWebhookInteractionsForRetry,
  countExcludedFailedWebhookInteractions,
  countUnverifiedWebhookInteractions,
  getOutgoingWebhookDeliverySummaries,
} from './webhooks-interactions.js';
export {
  type IncomingWebhookRow,
  type OutgoingWebhookDeliverySummaryRow,
  type OutgoingWebhookRow,
  type WebhookInteractionDirection,
  type WebhookInteractionStatus,
  type WebhookInteractionRow,
  type WebhookInteractionSummary,
  type OutgoingDeliveryStatus,
  type WebhookInteractionListRow,
  type WebhookSecretColumns,
  type WebhookKeyInput,
  type WebhookSecretTable,
  type WebhookSecretBackfillOptions,
  type WebhookSecretBackfillReport,
  type WebhookSecretKeyStats,
  type IncomingWebhookIdentityMatch,
  type IncomingWebhookActionRef,
  type IncomingWebhookUnmatchedKind,
  type IncomingWebhookUnmatchedStatus,
  type IncomingWebhookUnmatchedEventRow,
} from './webhooks-types.js';
export {
  WEBHOOK_SECRET_PREVIOUS_GRACE_MS,
  webhookKeyId,
  encryptWebhookSecret,
  resolveWebhookSecret,
  resolvePreviousWebhookSecret,
  hasWebhookSecret,
  backfillWebhookSecrets,
  getWebhookSecretKeyStats,
} from './webhooks-secrets.js';
export {
  getIncomingWebhooks,
  getIncomingWebhookById,
  updateIncomingWebhookConfig,
  updateIncomingWebhookMaskedSample,
  createIncomingWebhook,
  updateIncomingWebhook,
  deleteIncomingWebhook,
  restoreIncomingWebhook,
} from './webhooks-incoming.js';
export {
  getOutgoingWebhooks,
  getOutgoingWebhookById,
  createOutgoingWebhook,
  updateOutgoingWebhook,
  deleteOutgoingWebhook,
  restoreOutgoingWebhook,
  getActiveOutgoingWebhooksByEvent,
} from './webhooks-outgoing.js';
export {
  recordIncomingWebhookUnmatched,
  listIncomingWebhookUnmatched,
  countIncomingWebhookUnmatched,
  getIncomingWebhookUnmatchedById,
  resolveIncomingWebhookUnmatched,
} from './webhooks-unmatched.js';

export { readScopedWebhookRetries } from './webhooks-interactions-retry-reads.js';
