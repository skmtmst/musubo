import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const SQL = [
  "WITH approval_rows AS (\n  SELECT\n    n.id,\n    n.line_account_id,\n    n.channel,\n    CASE\n      WHEN n.metadata IS NOT NULL\n        AND json_valid(n.metadata) = 1\n        AND json_type(n.metadata) = 'object'\n        AND json_type(n.metadata, '$.broadcastId') = 'text'\n        AND trim(json_extract(n.metadata, '$.broadcastId')) <> ''\n      THEN trim(json_extract(n.metadata, '$.broadcastId'))\n      ELSE NULL\n    END AS broadcast_id\n  FROM notifications n\n  WHERE n.event_type LIKE 'broadcast.approval.%'\n     OR (n.category = 'update' AND lower(n.event_type) LIKE '%approval%')\n),\nevaluated AS (\n  SELECT\n    a.id,\n    a.line_account_id,\n    a.channel,\n    a.broadcast_id,\n    CASE WHEN a.broadcast_id IS NOT NULL\n      AND EXISTS (SELECT 1 FROM broadcasts b WHERE b.id = a.broadcast_id)\n      THEN 1 ELSE 0 END AS has_broadcast,\n    (SELECT bec.created_via FROM broadcast_execution_contexts bec\n      WHERE bec.broadcast_id = a.broadcast_id) AS ctx_created_via,\n    CASE WHEN a.broadcast_id IS NOT NULL\n      AND EXISTS (\n        SELECT 1 FROM mcp_call_logs l\n        WHERE l.target_type = 'broadcast'\n          AND l.target_id = a.broadcast_id\n          AND l.result = 'ok'\n      ) THEN 1 ELSE 0 END AS has_mcp_log\n  FROM approval_rows a\n),\nclassified AS (\n  SELECT\n    e.id,\n    e.line_account_id,\n    e.channel,\n    CASE\n      WHEN e.line_account_id IS NULL THEN 'quarantined_unknown_approval'\n      WHEN e.broadcast_id IS NULL THEN 'quarantined_unknown_approval'\n      WHEN e.has_broadcast = 0 THEN 'quarantined_unknown_approval'\n      WHEN e.ctx_created_via = 'manual' AND e.has_mcp_log = 1 THEN 'quarantined_unknown_approval'\n      WHEN e.ctx_created_via = 'mcp' OR e.has_mcp_log = 1 THEN 'mcp_broadcast_approvers'\n      WHEN e.ctx_created_via = 'manual' AND e.has_mcp_log = 0 THEN 'broadcast_approvers'\n      ELSE 'quarantined_unknown_approval'\n    END AS target_scope,\n    CASE\n      WHEN e.line_account_id IS NULL THEN 'missing_line_account_id'\n      WHEN e.broadcast_id IS NULL THEN 'missing_or_invalid_broadcast_id'\n      WHEN e.has_broadcast = 0 THEN 'broadcast_not_found'\n      WHEN e.ctx_created_via = 'manual' AND e.has_mcp_log = 1 THEN 'conflicting_manual_and_mcp_log'\n      WHEN e.ctx_created_via = 'mcp' THEN 'context_mcp'\n      WHEN e.has_mcp_log = 1 THEN 'mcp_call_log_only'\n      WHEN e.ctx_created_via = 'manual' THEN 'context_manual'\n      WHEN e.ctx_created_via IS NULL THEN 'missing_execution_context'\n      ELSE 'unexpected_created_via'\n    END AS classification_reason\n  FROM evaluated e\n),\nread_counts AS (\n  SELECT notification_id, COUNT(*) AS read_rows\n  FROM staff_notification_reads\n  GROUP BY notification_id\n)\nSELECT\n  c.target_scope,\n  c.classification_reason,\n  COUNT(*) AS notification_count,\n  SUM(CASE WHEN c.channel IN ('dashboard', 'center') THEN 1 ELSE 0 END) AS center_visible_count,\n  COUNT(DISTINCT c.line_account_id) AS affected_account_count,\n  COALESCE(SUM(rc.read_rows), 0) AS read_record_count\nFROM classified c\nLEFT JOIN read_counts rc ON rc.notification_id = c.id\nGROUP BY c.target_scope, c.classification_reason\nORDER BY c.target_scope, c.classification_reason;",
  "WITH approval_rows AS (\n  SELECT\n    n.id,\n    n.line_account_id,\n    n.channel,\n    CASE\n      WHEN n.metadata IS NOT NULL\n        AND json_valid(n.metadata) = 1\n        AND json_type(n.metadata) = 'object'\n        AND json_type(n.metadata, '$.broadcastId') = 'text'\n        AND trim(json_extract(n.metadata, '$.broadcastId')) <> ''\n      THEN trim(json_extract(n.metadata, '$.broadcastId'))\n      ELSE NULL\n    END AS broadcast_id\n  FROM notifications n\n  WHERE n.event_type LIKE 'broadcast.approval.%'\n     OR (n.category = 'update' AND lower(n.event_type) LIKE '%approval%')\n),\nevaluated AS (\n  SELECT\n    a.id,\n    a.line_account_id,\n    a.channel,\n    a.broadcast_id,\n    CASE WHEN a.broadcast_id IS NOT NULL\n      AND EXISTS (SELECT 1 FROM broadcasts b WHERE b.id = a.broadcast_id)\n      THEN 1 ELSE 0 END AS has_broadcast,\n    (SELECT bec.created_via FROM broadcast_execution_contexts bec\n      WHERE bec.broadcast_id = a.broadcast_id) AS ctx_created_via,\n    CASE WHEN a.broadcast_id IS NOT NULL\n      AND EXISTS (\n        SELECT 1 FROM mcp_call_logs l\n        WHERE l.target_type = 'broadcast'\n          AND l.target_id = a.broadcast_id\n          AND l.result = 'ok'\n      ) THEN 1 ELSE 0 END AS has_mcp_log\n  FROM approval_rows a\n),\nclassified AS (\n  SELECT\n    e.id,\n    e.line_account_id,\n    e.channel,\n    CASE\n      WHEN e.line_account_id IS NULL THEN 'quarantined_unknown_approval'\n      WHEN e.broadcast_id IS NULL THEN 'quarantined_unknown_approval'\n      WHEN e.has_broadcast = 0 THEN 'quarantined_unknown_approval'\n      WHEN e.ctx_created_via = 'manual' AND e.has_mcp_log = 1 THEN 'quarantined_unknown_approval'\n      WHEN e.ctx_created_via = 'mcp' OR e.has_mcp_log = 1 THEN 'mcp_broadcast_approvers'\n      WHEN e.ctx_created_via = 'manual' AND e.has_mcp_log = 0 THEN 'broadcast_approvers'\n      ELSE 'quarantined_unknown_approval'\n    END AS target_scope\n  FROM evaluated e\n),\nquarantined AS (\n  SELECT id, line_account_id, channel\n  FROM classified\n  WHERE target_scope = 'quarantined_unknown_approval'\n    AND line_account_id IS NOT NULL\n),\nquarantined_accounts AS (\n  SELECT\n    q.line_account_id,\n    COUNT(*) AS quarantined_notification_count,\n    SUM(CASE WHEN q.channel IN ('dashboard', 'center') THEN 1 ELSE 0 END) AS quarantined_center_visible_count\n  FROM quarantined q\n  GROUP BY q.line_account_id\n),\nquarantined_reads_by_staff AS (\n  SELECT DISTINCT q.line_account_id, r.staff_id\n  FROM quarantined q\n  JOIN staff_notification_reads r ON r.notification_id = q.id\n),\nvisible_staff AS (\n  SELECT\n    qa.line_account_id,\n    qa.quarantined_notification_count,\n    qa.quarantined_center_visible_count,\n    sm.id AS staff_id,\n    sm.role,\n    sm.access_level,\n    CASE\n      WHEN sm.permission_keys IS NOT NULL\n        AND json_valid(sm.permission_keys) = 1\n        AND json_type(sm.permission_keys) = 'array'\n        AND EXISTS (SELECT 1 FROM json_each(sm.permission_keys) j WHERE j.value = 'broadcast.approve')\n      THEN 1 ELSE 0\n    END AS has_broadcast_approve\n  FROM quarantined_accounts qa\n  LEFT JOIN line_accounts la ON la.id = qa.line_account_id\n  LEFT JOIN staff_members sm\n    ON la.id IS NOT NULL\n   AND sm.is_active = 1\n   AND sm.invite_status = 'active'\n   AND COALESCE(sm.tenant_id, '00000000-0000-4000-8000-000000000001')\n       = COALESCE(la.tenant_id, '00000000-0000-4000-8000-000000000001')\n   AND (\n     COALESCE(sm.tenant_id, '00000000-0000-4000-8000-000000000001') = '00000000-0000-4000-8000-000000000001'\n     OR EXISTS (SELECT 1 FROM tenants t WHERE t.id = sm.tenant_id AND t.status = 'active')\n   )\n   AND (\n     COALESCE(sm.account_scope, 'all') = 'all'\n     OR EXISTS (\n       SELECT 1 FROM staff_account_scopes sas\n       WHERE sas.staff_id = sm.id AND sas.line_account_id = la.id\n     )\n   )\n)\nSELECT\n  vs.line_account_id,\n  vs.quarantined_notification_count,\n  vs.quarantined_center_visible_count,\n  COALESCE(vs.role, '(none)') AS role,\n  COALESCE(vs.access_level, '(none)') AS access_level,\n  COALESCE(vs.has_broadcast_approve, 0) AS has_broadcast_approve,\n  COUNT(DISTINCT vs.staff_id) AS visible_staff_count,\n  COUNT(DISTINCT qrs.staff_id) AS staff_with_read_count\nFROM visible_staff vs\nLEFT JOIN quarantined_reads_by_staff qrs\n  ON qrs.line_account_id = vs.line_account_id\n AND qrs.staff_id = vs.staff_id\nGROUP BY\n  vs.line_account_id,\n  vs.quarantined_notification_count,\n  vs.quarantined_center_visible_count,\n  COALESCE(vs.role, '(none)'),\n  COALESCE(vs.access_level, '(none)'),\n  COALESCE(vs.has_broadcast_approve, 0)\nORDER BY vs.line_account_id, role, access_level, has_broadcast_approve DESC;"
];

export function counts(rows, fields) {
  return rows.map(row => Object.fromEntries(fields.map(field => {
    if (!Number.isSafeInteger(row[field]) || row[field] < 0) throw new Error('invalid_result');
    return [field, row[field]];
  })));
}
export const FIELDS = [
  ['notification_count', 'center_visible_count', 'affected_account_count', 'read_record_count'],
  ['quarantined_notification_count', 'quarantined_center_visible_count', 'visible_staff_count', 'staff_with_read_count'],
];
const LABELS = [
  { target_scope: ['quarantined_unknown_approval', 'mcp_broadcast_approvers', 'broadcast_approvers'], classification_reason: ['missing_line_account_id', 'missing_or_invalid_broadcast_id', 'broadcast_not_found', 'conflicting_manual_and_mcp_log', 'context_mcp', 'mcp_call_log_only', 'context_manual', 'missing_execution_context', 'unexpected_created_via'] },
  { role: ['owner', 'admin', 'staff', '(none)'], access_level: ['full', 'read_only', '(none)'], has_broadcast_approve: [0, 1] },
];
export function formatRows(rows, index) {
  const accounts = new Map();
  const numeric = counts(rows, FIELDS[index]);
  return rows.map((row, i) => {
    const result = {};
    if (index === 1) {
      if (typeof row.line_account_id !== 'string' || !row.line_account_id) throw new Error('invalid_result');
      if (!accounts.has(row.line_account_id)) accounts.set(row.line_account_id, accounts.size + 1);
      result.account = `account_${accounts.get(row.line_account_id)}`;
    }
    for (const [key, allowed] of Object.entries(LABELS[index])) {
      if (!allowed.includes(row[key])) throw new Error('invalid_result');
      result[key] = row[key];
    }
    return { ...result, ...numeric[i] };
  });
}
export async function run() {
  for (const name of ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN', 'GITHUB_STEP_SUMMARY']) {
    if (!process.env[name]?.trim()) throw new Error(`missing_${name.toLowerCase()}`);
  }
  const outputs = [];
  for (let i = 0; i < SQL.length; i++) {
    const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID}/d1/database/00bd7aca-950b-4d67-b865-fd7427b9c43f/query`, {
      method: 'POST', headers: { authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ sql: SQL[i] }),
    });
    if (!response.ok) throw new Error(`http_${response.status}`);
    const body = await response.json();
    if (body?.success !== true || body.result?.length !== 1 || body.result[0].success !== true || !Array.isArray(body.result[0].results)) throw new Error('d1_error');
    outputs.push(formatRows(body.result[0].results, i));
  }
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `検証環境の集計（本番の影響件数ではありません）\n\n\`\`\`json\n${JSON.stringify(outputs, null, 2)}\n\`\`\`\n`);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await run(); } catch (error) {
    const code = /^(http_[1-5][0-9]{2}|d1_error|invalid_result|missing_cloudflare_account_id|missing_cloudflare_api_token|missing_github_step_summary)$/.test(error?.message) ? error.message : 'read_failed';
    console.error(`集計に失敗しました: ${code}`); process.exitCode = 1;
  }
}
