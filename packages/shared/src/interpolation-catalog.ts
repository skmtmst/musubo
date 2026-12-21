/** 候補の定義だけを返す契約。顧客の回答・予約・非公開添付の値を含めない。 */
export const INTERPOLATION_SURFACES = [
  'broadcast', 'scenario_first_step', 'scenario_step', 'template', 'auto_reply',
  'friend_add', 'reminder', 'chat', 'chat_schedule', 'mobile_chat', 'quick_send',
  'ec_auto_line', 'nen_campaign', 'restaurant_followup', 'hq_broadcast',
  'hq_template', 'hq_delivery', 'booking_notice', 'form_reply', 'scenario_question',
  'automation', 'rich_menu', 'friend_direct', 'mileage_notification',
] as const;
export type InterpolationSurface = typeof INTERPOLATION_SURFACES[number];
export type InterpolationMedia = 'line' | 'email' | 'instagram';
export type InterpolationCategory = 'name' | 'friend_field' | 'common_var' | 'form_answer' | 'reservation' | 'date' | 'store' | 'special';
export type InterpolationValueType = 'text' | 'number' | 'date' | 'datetime' | 'url' | 'multi_select' | 'attachment';
export type InterpolationDisabledCode =
  | 'unsupported_surface' | 'unsupported_media' | 'identity_required' | 'feature_disabled'
  | 'attachment_only' | 'private_attachment' | 'context_required' | 'mapping_required'
  | 'unavailable' | 'resolver_pending';
export interface InterpolationDisabledReason {
  code: InterpolationDisabledCode;
  message: string;
}
export interface InterpolationCandidateSource {
  kind: 'builtin' | 'friend_field' | 'common_var' | 'form_block' | 'reservation' | 'special';
  accountId: string;
  definitionId?: string;
  formId?: string;
  blockId?: string;
}
export interface InterpolationCandidate {
  /** 店・定義・ブロックを含む安定ID。表示名や質問の並び順をIDにしない。 */
  id: string;
  /** 波括弧を含む保存文字列。既存の記法を書き換えない。 */
  token: string;
  label: string;
  category: InterpolationCategory;
  type: InterpolationValueType;
  source: InterpolationCandidateSource;
  disabledReason: InterpolationDisabledReason | null;
  /** 固定の見本だけ。顧客の実値を例として返してはいけない。 */
  example: string | null;
  perRecipient: boolean;
  targetSupport?: Array<{accountId:string;supported:boolean;reason:string|null}>;
}
export interface InterpolationCandidatesRequest {
  accountId: string;
  surface: InterpolationSurface;
  media: InterpolationMedia;
  /** 統括で配る先。単店でも候補の所属はaccountIdに固定する。 */
  targetAccountIds?: string[];
  interpolationMappings?: import('./interpolation-definition-reference.js').HqInterpolationMapping[];
}
/** GET /api/interpolation/candidates の ApiResponse.data。値の解決は別処理。 */
export interface InterpolationCandidatesResponse {
  accountId: string;
  surface: InterpolationSurface;
  media: InterpolationMedia;
  targetAccountIds: string[];
  candidates: InterpolationCandidate[];
  /** 任意の日数・目標日をUIで生成できるか。候補の固定例だけには限定しない。 */
  capabilities: { dateOffset: boolean; daysUntil: boolean };
}

/** 回答履歴の安定ID。番号・表示名・JSONのパスを受け付けない。 */
const ANSWER_ID = '[A-Za-z0-9_-]+';
const ANSWER_TOKEN = new RegExp(`^answer:(${ANSWER_ID}):(${ANSWER_ID})$`);
export function parseFormAnswerInterpolation(name: string): { formId: string; blockId: string } | null {
  const match = ANSWER_TOKEN.exec(name);
  return match ? { formId: match[1], blockId: match[2] } : null;
}
export function formAnswerInterpolationToken(formId: string, blockId: string): string {
  const name = `answer:${formId}:${blockId}`;
  if (!parseFormAnswerInterpolation(name)) throw new Error('invalid_form_answer_reference');
  return `{{${name}}}`;
}

/** 予約の旧記法も同じ受取人別分類へ。予約URLは店の一般URLと区別する。 */
export const RECIPIENT_RESERVATION_KEYS = [
  'reservation_datetime', 'course_name', 'menu_name', 'staff_name', 'guest_count', 'meet_url',
] as const;
export function isRecipientReservationInterpolation(name: string): boolean {
  const key = name.startsWith('var.') ? name.slice(4) : name.startsWith('reservation.') ? name.slice(12) : name;
  return (RECIPIENT_RESERVATION_KEYS as readonly string[]).includes(key);
}

/** 文脈のIDはHTTPの候補取得から受けず、本人・店の検査後に送信処理が設定する。 */
export interface InterpolationResolutionContext {
  accountId: string;
  friendId: string;
  surface: InterpolationSurface;
  media: InterpolationMedia;
  executionAt: string;
  timeZone: string;
  triggerSubmissionId?: string;
  reservation?: {
    kind: 'restaurant' | 'booking' | 'event' | 'calendar' | 'meet';
    id: string;
  };
}

/** 正常な本回答の選択方針。指定された契機の回答が不正なら最新へ逃がさず停止。 */
export const FORM_ANSWER_SELECTION_POLICY = {
  primary: 'trigger_submission',
  fallback: 'latest_valid_real_submission',
  order: ['created_at_desc', 'id_desc'],
  reference: 'stable_block_id',
  exclude: ['test', 'anonymous', 'deleted', 'invalid'],
  invalidTrigger: 'stop',
  missingValue: 'stop',
  attachments: 'never_convert_to_text_or_public_url',
} as const;
