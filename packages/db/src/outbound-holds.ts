import { APPROVAL_NOTICE_WAITING_CODE } from './affiliate-offers.js';
import { STATEMENT_NOTICE_PENDING_CODE } from './affiliate-payouts.js';

/**
 * まだ1通も送っていない知らせを、送信の記録の表へ「待ち」として置く時の印の一覧。
 * 表の決まりで status は 'failed' になるが、送信の失敗ではない。待ちの印を新しく作る時は、ここに足す。
 */
export const OUTBOUND_HOLD_CODES: readonly string[] = [APPROVAL_NOTICE_WAITING_CODE, STATEMENT_NOTICE_PENDING_CODE];

/** 送信の失敗として数える・並べる行だけに絞る条件。column は failure_code の列。待ちの印の行を外す。 */
export function notOutboundHoldSql(column: string): string {
  return `(${column} IS NULL OR ${column} NOT IN (${OUTBOUND_HOLD_CODES.map((code) => `'${code}'`).join(', ')}))`;
}
