import { followTimeSql } from '@line-crm/db';
import { visibleMessage } from '../features/store-mail/index.js';
export const threads = `FROM account_email_threads t JOIN account_email_connections c ON c.id=t.connection_id`;
export const visible = "c.account_id=? AND c.status='connected'";
/** 未読と待ち時間は、受け取ったメールだけで数える。返信しても、ほかの人の未読は増えない。 */
export const latest = () =>
  `(SELECT id FROM account_email_messages WHERE thread_id=t.id AND direction='incoming' ORDER BY ${followTimeSql('created_at')} DESC,id DESC LIMIT 1)`;
export const lastIncomingAt = () => `(SELECT created_at FROM account_email_messages WHERE thread_id=t.id AND direction='incoming' ORDER BY ${followTimeSql('created_at')} DESC,id DESC LIMIT 1)`;
/** 一覧に出す最後の1通。送っている途中の返信は出さない。 */
export const newest = () => `(SELECT n.id FROM account_email_messages n WHERE n.thread_id=t.id AND ${visibleMessage('n')} ORDER BY ${followTimeSql('n.created_at')} DESC,n.id DESC LIMIT 1)`;
export const newestAt = () => `(SELECT n.created_at FROM account_email_messages n WHERE n.thread_id=t.id AND ${visibleMessage('n')} ORDER BY ${followTimeSql('n.created_at')} DESC,n.id DESC LIMIT 1)`;
export const emailActivityAt = () => `COALESCE(${newestAt()},t.last_message_at)`;
const emailActivityTime = () => `(SELECT ${followTimeSql('activity.value')} FROM (SELECT ${emailActivityAt()} AS value LIMIT 1) activity)`;
const readJoin = ' LEFT JOIN account_email_reads r ON r.thread_id=t.id AND r.staff_id=?';
export const unread = () => `(r.last_message_id IS NOT ${latest()})`;
export type StoreEmailFilter = {
  statuses: readonly string[];
  needsReply?: boolean;
  matchUnassigned: boolean;
  query?: string;
  unreadOnly?: boolean;
  overdue?: boolean;
  from?: string | null;
  to?: string | null;
};
export function emailStatuses(status = 'open'): string[] {
  if (!status) status = 'open';
  const all = ['unread', 'in_progress', 'on_hold', 'resolved'];
  if (status === 'open') return all.slice(0, 3);
  return status === 'all' ? all : [status];
}
export function storeEmailFilter(filter: StoreEmailFilter) {
  const terms = [visible];
  const binds: string[] = [];
  if (!filter.matchUnassigned) terms.push('0=1');
  terms.push('t.status IN (SELECT value FROM json_each(?))');
  binds.push(JSON.stringify(filter.statuses));
  if (filter.needsReply || filter.overdue) terms.push("t.status='unread'");
  if (filter.unreadOnly) terms.push(unread());
  if (filter.overdue) { terms.push(`${followTimeSql(lastIncomingAt())}<=julianday(?)`); binds.push(new Date(Date.now()-3600000).toISOString()); }
  if (filter.from) {
    terms.push(`${emailActivityTime()}>=(SELECT ${followTimeSql('boundary.value')} FROM (SELECT ? AS value) boundary)`);
    binds.push(filter.from);
  }
  if (filter.to) {
    terms.push(`${emailActivityTime()}<=(SELECT ${followTimeSql('boundary.value')} FROM (SELECT ? AS value) boundary)`);
    binds.push(filter.to);
  }
  if (filter.query) {
    terms.push(`(instr(lower(t.customer_email),lower(?)) OR instr(lower(t.customer_name),lower(?))
      OR instr(lower(t.subject),lower(?)) OR EXISTS (SELECT 1 FROM account_email_messages s
        WHERE s.thread_id=t.id AND instr(lower(s.body_text),lower(?))))`);
    binds.push(filter.query, filter.query, filter.query, filter.query);
  }
  return { sql: threads + readJoin + ' WHERE ' + terms.join(' AND '), binds };
}
