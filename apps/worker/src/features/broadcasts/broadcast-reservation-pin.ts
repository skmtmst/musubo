import { combinedMessageContent, parseBroadcastMessageParts } from './broadcast-message-set.js';
import {
  BroadcastCommonVarResolutionError,
  planReservationCommonVarPin,
  type ReservationCommonVarPin,
} from '../../services/common-var-snapshot.js';

/** 予約として保存される配信の中身。保存前の値で固定の値を決めるために使う。 */
export interface ReservationDefinition {
  message_type: string;
  message_content: string;
  message_bubbles_json?: string | null;
  message_options_json?: string | null;
  alt_text?: string | null;
  line_account_id?: string | null;
  account_ids?: string | null;
}

/** 予約の保存と同じ batch で書く、共通情報の版の固定を決める。 */
export async function reservationCommonVarPin(
  db: D1Database,
  definition: ReservationDefinition,
  scheduledAt: string,
): Promise<ReservationCommonVarPin | null> {
  const parts = parseBroadcastMessageParts({
    messageType: definition.message_type,
    messageContent: definition.message_content,
    messageBubblesJson: definition.message_bubbles_json ?? null,
    messageOptionsJson: definition.message_options_json ?? null,
    altText: definition.alt_text ?? null,
  });
  return planReservationCommonVarPin(db, definition, combinedMessageContent(parts), scheduledAt);
}

const FAILURE_LABELS: Record<string, string> = {
  missing: '見つかりません',
  stopped: '止めています',
  draft: '下書きのままです',
  expired: '予約の日時には期限が切れています',
  not_started: '予約の日時にはまだ使えません',
  fallback_missing: '期限切れのときの代わりの値がありません',
  invalid_window: '使える期間が正しくありません',
};

/** 予約できない理由を、運用者が直せる形で返す。 */
export function reservationPinErrorBody(error: BroadcastCommonVarResolutionError) {
  const first = error.failures[0];
  const reason = first ? FAILURE_LABELS[first.reason] ?? '使えません' : '使えません';
  return {
    success: false as const,
    code: 'COMMON_VAR_UNRESOLVED',
    error: first
      ? `共通情報「${first.varKey}」が${reason}。共通情報を直してから予約してください。`
      : '共通情報を確かめてから予約してください。',
    failures: error.failures.map(({ varKey, reason: failureReason }) => ({ varKey, reason: failureReason })),
  };
}

/** 予約の保存と同じ batch に入れた版の照合（guard）が落ちたエラーか。 */
export function isCommonVarGuardError(error: unknown): boolean {
  return error instanceof Error && /malformed JSON/i.test(error.message);
}

/** 予約の保存と版の固定のあいだに共通情報が書き換わったときの 409 応答。 */
export function reservationPinConflictErrorBody() {
  return {
    success: false as const,
    code: 'COMMON_VAR_VERSION_CONFLICT',
    error: '共通情報がほかの人に変えられました。確かめ直してください。',
  };
}

export { BroadcastCommonVarResolutionError };
