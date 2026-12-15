import { collectInputs, parseLayout, validateAnswer, formatAnswerValue, type FormInputBlock } from '@line-crm/shared';

export type FormAnswerFailureReason = 'form_unavailable' | 'question_unavailable' | 'submission_unavailable' | 'invalid_answer' | 'missing_answer' | 'attachment_only' | 'context_required';
export class FormAnswerResolutionError extends Error {
  constructor(readonly reason: FormAnswerFailureReason, readonly formId: string, readonly blockId: string) {
    super(`form_answer_unresolved:${reason}`);
    this.name = 'FormAnswerResolutionError';
  }
}
export interface FormAnswerDefinition { id: string; name: string; layout: string | null }
/** 候補用には公開中の定義だけを読み、回答行・値・添付URLは一切読まない。 */
export async function listFormAnswerDefinitions(db: D1Database, accountId: string): Promise<FormAnswerDefinition[]> {
  const rows = await db.prepare(`SELECT f.id, v.name, v.layout FROM forms f
    JOIN form_accounts a ON a.form_id=f.id AND a.line_account_id=?
    JOIN form_versions v ON v.id=f.current_published_version_id AND v.form_id=f.id
    WHERE f.status='active' AND f.is_active=1 ORDER BY f.id`).bind(accountId).all<FormAnswerDefinition>();
  return rows.results;
}
export function formAnswerBlocks(layout: string | null): FormInputBlock[] {
  if (!layout) return [];
  return collectInputs(parseLayout(layout));
}

/** 対象の店・本人をSQLで束縛する。指定の契機が無効なら他の回答へ逃がさない。 */
export async function resolveFormAnswerInterpolation(db: D1Database, input: {
  accountId: string; friendId: string; formId: string; blockId: string; triggerSubmissionId?: string;
}): Promise<string> {
  const stop = (reason: FormAnswerFailureReason): never => { throw new FormAnswerResolutionError(reason, input.formId, input.blockId); };
  const current = await db.prepare(`SELECT v.layout FROM forms f
    JOIN form_accounts a ON a.form_id=f.id AND a.line_account_id=?
    JOIN form_versions v ON v.id=f.current_published_version_id AND v.form_id=f.id
    JOIN friends fr ON fr.id=? AND fr.line_account_id=a.line_account_id
    WHERE f.id=? AND f.status='active' AND f.is_active=1`)
    .bind(input.accountId, input.friendId, input.formId).first<{layout:string|null}>();
  if (!current) return stop('form_unavailable');
  const currentBlock = formAnswerBlocks(current.layout).find(b => b.id === input.blockId);
  if (!currentBlock || currentBlock.hidden) return stop('question_unavailable');
  if (currentBlock.type === 'file') return stop('attachment_only');
  if (currentBlock.type === 'booking') return stop('context_required');
  const row = await db.prepare(`SELECT fs.data, fs.form_version_id, v.layout FROM form_submissions fs
    JOIN friends fr ON fr.id=fs.friend_id AND fr.line_account_id=?
    JOIN form_accounts a ON a.form_id=fs.form_id AND a.line_account_id=fr.line_account_id
    LEFT JOIN form_versions v ON v.id=fs.form_version_id AND v.form_id=fs.form_id
    WHERE fs.form_id=? AND fs.friend_id=? AND fs.is_test=0 AND json_valid(fs.data)
      ${input.triggerSubmissionId ? 'AND fs.id=?' : ''}
    ORDER BY fs.created_at DESC, fs.id DESC LIMIT 1`)
    .bind(input.accountId, input.formId, input.friendId, ...(input.triggerSubmissionId ? [input.triggerSubmissionId] : []))
    .first<{data:string; form_version_id:string|null; layout:string|null}>();
  if (!row) return stop('submission_unavailable');
  // 古い回答も当時のブロックID→保存キーで読む。同名質問の作り直しとは結び付けない。
  const block = row.form_version_id ? formAnswerBlocks(row.layout).find(b => b.id === input.blockId) : currentBlock;
  if (!block || block.type !== currentBlock.type || block.hidden) return stop('question_unavailable');
  const data: unknown = JSON.parse(row.data);
  if (!data || typeof data !== 'object' || Array.isArray(data)) return stop('invalid_answer');
  const value = Object.hasOwn(data, block.name) ? (data as Record<string, unknown>)[block.name] : undefined;
  if (value === undefined || value === null || (typeof value === 'string' && !value.trim()) || (Array.isArray(value) && value.length === 0)) return stop('missing_answer');
  if (Array.isArray(value) && value.some(item => typeof item !== 'string')) return stop('invalid_answer');
  if (validateAnswer(block, value)) return stop('invalid_answer');
  if (typeof value === 'object' && !(block.type === 'checkbox' && Array.isArray(value)) && !(block.type === 'address' && !Array.isArray(value))) return stop('invalid_answer');
  const formatted = formatAnswerValue(block, value);
  if (!formatted.trim()) return stop('missing_answer');
  return formatted;
}
