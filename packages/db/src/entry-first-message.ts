import { getMessageTemplateById, type MessageTemplate } from './message-templates.js';
import { getTemplateById, type TemplateRow } from './templates.js';
import { jstNow } from './utils.js';

/*
 * 友だち追加URLの「最初のメッセージ」。
 *
 * 選ぶ物の正本は templates。ただし entry_routes.intro_template_id の外部キーは message_templates を指すので、
 * templates の物を選んだ時は、同じ id で本文が空の行（控え）を message_templates に置いて参照だけを満たす。
 * 本文も名前も写さず、送る時に必ず templates の公開版を読む。本文のある message_templates の行は、共通の文として読む。
 */

/** 参照を満たすためだけの行を置く。同じ id の行があれば触らない。保存と同じ batch の先頭で流す。 */
export function firstMessageReferenceStatement(db: D1Database, id: string): D1PreparedStatement {
  const now = jstNow();
  return db.prepare(
    `INSERT INTO message_templates (id, name, message_type, message_content, created_at, updated_at)
     SELECT t.id, 'テンプレートの参照', 'text', '', ?, ? FROM templates t
      WHERE t.id = ? AND NOT EXISTS (SELECT 1 FROM message_templates m WHERE m.id = t.id)`,
  ).bind(now, now, id);
}

/** 一覧と詳細に出す名前。別のアカウントのテンプレートなら null を返す。 */
export const FIRST_MESSAGE_NAME_SQL = `COALESCE(
  (SELECT m.name FROM message_templates m WHERE m.id = entry_routes.intro_template_id AND m.message_content <> ''),
  (SELECT t.name FROM templates t WHERE t.id = entry_routes.intro_template_id AND t.line_account_id = entry_routes.line_account_id))`;

export type FirstMessageSource =
  | { kind: 'template'; row: TemplateRow }
  | { kind: 'shared'; row: MessageTemplate }
  | { kind: 'unavailable'; reason: 'missing' | 'unpublished' };

/** 選んだ id の中身を読む。消された物・別のアカウントの物・公開していない物は返さない。 */
export async function getFirstMessageSource(db: D1Database, id: string, lineAccountId: string | null): Promise<FirstMessageSource> {
  const shared = await getMessageTemplateById(db, id);
  if (shared) return { kind: 'shared', row: shared };
  const row = await getTemplateById(db, id);
  if (!row || !lineAccountId || row.line_account_id !== lineAccountId) return { kind: 'unavailable', reason: 'missing' };
  return Number(row.published_version ?? 0) < 1 ? { kind: 'unavailable', reason: 'unpublished' } : { kind: 'template', row };
}
