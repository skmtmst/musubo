import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const NAMES = ['approval_notifications', 'approval_center_visible', 'approval_affected_accounts', 'approval_read_records', 'approval_quarantined_notifications', 'approval_quarantined_center_visible', 'approval_quarantined_visible_staff', 'approval_quarantined_staff_with_reads',
  ...['quarantined_unknown_approval','mcp_broadcast_approvers','broadcast_approvers'].map(value => `approval_scope_${value}`),
  ...['missing_line_account_id','missing_or_invalid_broadcast_id','broadcast_not_found','conflicting_manual_and_mcp_log','context_mcp','mcp_call_log_only','context_manual','missing_execution_context','unexpected_created_via'].map(value => `approval_reason_${value}`),
  'approval_quarantined_staff_approve_0', 'approval_quarantined_staff_approve_1'];
export const STAGING_COUNT_TOKEN_MIN_LENGTH = 32;
export function isValidStagingCountToken(value) {
  return typeof value === 'string'
    && value.length >= STAGING_COUNT_TOKEN_MIN_LENGTH
    && value.trim() === value
    && !/[\s\u0000-\u001f\u007f]/.test(value);
}
export async function run() {
  const token = process.env.STAGING_COUNT_TOKEN;
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (!token || !summary) throw new Error('missing_configuration');
  if (!isValidStagingCountToken(token)) throw new Error('invalid_configuration');
  const results = [];
  for (const name of NAMES) {
    const response = await fetch(`https://stg-api.musubo.jp/internal/staging-counts/${name}`, { headers: { authorization: `Bearer ${token}` }, redirect: 'error' });
    if (!response.ok) throw new Error('request_failed');
    const data = await response.json();
    if (data.name !== name || data.database !== 'nen-line-stg' || !Number.isSafeInteger(data.count) || data.count < 0 || typeof data.countedAt !== 'string' || !Number.isFinite(Date.parse(data.countedAt))) throw new Error('invalid_result');
    results.push({ name, count: data.count, countedAt: data.countedAt });
  }
  appendFileSync(summary, `検証環境の集計（本番の件数ではありません）\n\n\`\`\`json\n${JSON.stringify(results, null, 2)}\n\`\`\`\n`);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await run(); } catch { console.error('集計に失敗しました'); process.exitCode = 1; }
}
