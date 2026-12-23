/** 分析レポートの送付履歴に出す理由。ここに無い文は内部のエラー文を含みうるので、画面にも応答にも出さない。 */
export const ANALYTICS_REPORT_DELIVERY_REASONS = {
  dashboard_failed: '管理画面のお知らせを作る途中でエラーが起きました',
  email_failed: 'メールを送る途中でエラーが起きました',
  line_failed: 'LINEで送る途中でエラーが起きました',
  email_not_sent: 'メールを送れませんでした（届いていません）',
  line_not_sent: 'LINEを送れませんでした（届いていません）',
  dashboard_unknown: '管理画面のお知らせを作れたか確かめられませんでした',
  email_unknown: 'メールが届いたか確かめられませんでした',
  line_unknown: 'LINEが届いたか確かめられませんでした',
  interrupted: '送っている途中で止まったため、届いたか分かりません',
  not_attempted: '送る前の確認ができなかったため送りませんでした',
  line_token_missing: 'LINEの接続の設定が無いため送れませんでした',
  line_credential_unreadable: 'LINEの接続の設定を読めないため送れませんでした',
  staff_missing: '担当者の登録が無いため送りませんでした（退職・削除の可能性があります）',
  staff_inactive: '担当者が利用停止中のため送りませんでした',
  staff_out_of_scope: 'このLINEアカウントの閲覧範囲から外れたため送りませんでした',
} as const;

export const ANALYTICS_REPORT_UNKNOWN_REASON = '送れませんでした（理由を確かめられません）';

const REASONS_BY_CODE = new Map<unknown, string>(Object.entries(ANALYTICS_REPORT_DELIVERY_REASONS));
const KNOWN_REASONS = new Set<unknown>(REASONS_BY_CODE.values());

/** 保存済みの理由を、画面に出してよい決まった言葉にする。理由が無い時は何も出さない。 */
export function analyticsReportDeliveryReason(reason: unknown): string | undefined {
  if (reason === undefined || reason === null || reason === '') return undefined;
  if (KNOWN_REASONS.has(reason)) return reason as string;
  return REASONS_BY_CODE.get(reason) ?? ANALYTICS_REPORT_UNKNOWN_REASON;
}

const ERROR_CODES = new Set(['analytics_report_failed', 'report_build_failed', 'schedule_changed_before_send', 'worker_interrupted']);

export function analyticsReportErrorCode(code: string | null): string | null {
  return code === null || ERROR_CODES.has(code) ? code : 'analytics_report_failed';
}
