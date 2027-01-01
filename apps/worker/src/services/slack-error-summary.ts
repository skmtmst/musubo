import {FOLDER_WRITE_FAILURES} from '../lib/folder-write-failure.js';
export type HarnessErrorReport = {
  source: 'worker' | 'admin';
  incidentId?: string;
  method?: string;
  code?: string;
  folderWrite?: {operation:string;reason:string};
  cleanup?: {reason:string;holds:number;failures:number};
  message: string;
  path?: string;
  stack?: string;
  occurredAt?: string;
};

const SAFE_HTTP_METHODS = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/;
// 区切りの _ を必ず含み、1区切りは20文字以内・点不可の機械エラーコードだけを許可し、人名・16進文字列・メール断片・秘密値を除外する。
const SAFE_ERROR_DETAIL_CODE = /^(?=.{3,64}$)(?:[A-Z][A-Z0-9]{0,19}(?:_[A-Z0-9]{1,20})+|[a-z][a-z0-9]{0,19}(?:_[a-z0-9]{1,20})+)$/;

export function normalizedHarnessErrorMethod(value: string | undefined, fallbackPath?: string): string | undefined {
  const direct = (value || '').trim().toUpperCase();
  if (SAFE_HTTP_METHODS.test(direct)) return direct;
  return (fallbackPath || '').trim().match(/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+/)?.[1];
}

export function normalizedHarnessErrorDetailCode(value: string | undefined): string | undefined {
  const code = (value || '').trim();
  return SAFE_ERROR_DETAIL_CODE.test(code) ? code : undefined;
}

export function normalizedHarnessErrorPath(value: string | undefined): string {
  const raw = (value || '').replace(/\s+/g, ' ').trim().replace(/^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+/, '');
  let pathname: string;
  try {
    pathname = new URL(raw, 'https://invalid.local').pathname;
  } catch {
    return '/other';
  }
  // ID・ホスト・クエリ・ハッシュ・任意のパスには顧客情報が入り得るため、固定の製品領域だけを取り出す。
  const parts = pathname.split('/').filter(Boolean);
  const api = parts[0] === 'api';
  const area = parts[api ? 1 : 0];
  const areas = ['friends', 'friend-add-settings', 'inflow-links', 'booking', 'forms', 'events', 'webinars',
    'scenarios', 'broadcasts', 'settings', 'dashboard', 'integrations', 'calendar', 'inbox',
    'chats', 'tags', 'tag-groups', 'folders', 'mileage', 'action-scores', 'restaurant-test', 'staff', 'auth', 'hq', 'ops'];
  return areas.includes(area) ? `${api ? '/api' : ''}/${area}` : '/other';
}

export function harnessErrorCode(report: HarnessErrorReport): string {
  if(report.source==='worker' && ['hq_media_cleanup_manual_review','hq_media_cleanup_after_delete_failed','hq_media_cleanup_held'].includes(report.message))return report.message;
  if (report.source === 'worker' && report.message === 'restaurant_booking.customer_notice_overdue') return report.message;
  if (report.source === 'worker' && report.message === 'unhandled_worker_error') return 'unhandled_worker_error';
  const status = report.message.match(/\b(?:api|http)(?:\s+error)?\s*:?\s*([45]\d{2})\b/i)?.[1];
  return status ? `HTTP ${status}` : 'runtime_error';
}

export function harnessErrorIncidentKey(report: HarnessErrorReport): string {
  const path = normalizedHarnessErrorPath(report.path);
  const method = normalizedHarnessErrorMethod(report.method, report.path);
  const detailCode = normalizedHarnessErrorDetailCode(report.code);
  return [
    report.source === 'worker' ? 'worker' : 'admin',
    ...(method ? [method] : []),
    path,
    harnessErrorCode(report),
    ...(detailCode ? [detailCode] : []),
  ].join(':');
}

/** S01の契約を保持。Workerが作ったUUID以外の自由な値は通知へ渡さない。 */
export function safeWorkerIncidentId(report: HarnessErrorReport): string | undefined {
  return report.source === 'worker' && typeof report.incidentId === 'string'
    && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(report.incidentId)
    ? report.incidentId : undefined;
}

/** Fixed cleanup diagnostics only; never forward exception messages or resource identifiers. */
export function safeCleanupDiagnostic(report:HarnessErrorReport):string|undefined{
  const reasons=['PUBLICATION_PURGE_UNVERIFIED','RETENTION_ACTIVE','LEGACY_OBJECT_PROTECTED','USAGE_UNVERIFIED','MEDIA_IN_USE','SOURCE_CHANGED','DB_COMMIT_UNVERIFIED','SCAN_PROGRESS_LIMIT','CLEANUP_RETRY_REQUIRED','CLEANUP_LEASE_LOST','CLEANUP_UNKNOWN_ERROR'];
  const value=report.cleanup;
  if(report.source!=='worker' || !report.message.startsWith('hq_media_cleanup_') || !value || !reasons.includes(value.reason))return;
  if(![value.holds,value.failures].every(n=>Number.isSafeInteger(n)&&n>=0&&n<=1_000_000))return;
  return `reason=${value.reason}; holds=${value.holds}; failures=${value.failures}`;
}

export function safeFolderWriteDiagnostic(report:HarnessErrorReport):string|undefined{
 const value=report.folderWrite;
 if(report.source!=='worker'||report.message!=='unhandled_worker_error'||!value||!['tag_group_update','folder_swap'].includes(value.operation)||!(FOLDER_WRITE_FAILURES as readonly string[]).includes(value.reason))return;
 return `folder_write=${value.operation}; sqlite_failure=${value.reason}`;
}
