import { createNotificationOnce } from '@line-crm/db';
import type { BillingPaymentFailure } from './billing-payment-failure.js';
import { mailJstDate, mailMoney } from './musubo-mail-layout.js';

export const BILLING_BELL_EVENT = 'billing_payment_failed';
const STILL_UNPAID = "status IN ('open','uncollectible') AND amount_due>amount_paid";
const episodeId = (tenantId: string) => `musubo-unpaid:${tenantId}`;

export interface UnpaidNotice { episode: string; amountYen: number; failedAt: string; graceDeadlineAt: string }

/**
 * 今回の未払いの知らせの中身を、時期ごとに1つに決める。
 * 請求が2つに分かれて失敗しても、後から通知の順番が変わっても、同じ知らせは1回だけになる。
 */
export async function unpaidNotice(db: D1Database, tenantId: string, failure: BillingPaymentFailure, phase: string): Promise<UnpaidNotice> {
  const current = await db.prepare(`SELECT e.summary AS invoice FROM billing_events e JOIN billing_invoices i ON i.id=e.summary
    WHERE e.id=? AND i.tenant_id=? AND i.status IN ('open','uncollectible') AND i.amount_due>i.amount_paid`)
    .bind(episodeId(tenantId), tenantId).first<{ invoice: string }>();
  const episode = current?.invoice ?? failure.invoiceId;
  if (!current) {
    await db.prepare(`INSERT INTO billing_events (id,type,tenant_id,summary) VALUES (?,'musubo.unpaid',?,?)
      ON CONFLICT(id) DO UPDATE SET summary=excluded.summary`).bind(episodeId(tenantId), tenantId, episode).run();
  }
  const id = `notice:unpaid:${episode}:${phase}`;
  await db.prepare(`INSERT OR IGNORE INTO billing_events (id,type,tenant_id,summary) VALUES (?,'notice.unpaid',?,?)`)
    .bind(id, tenantId, JSON.stringify({ episode, amountYen: failure.amountYen, failedAt: failure.failedAt,
      graceDeadlineAt: failure.graceDeadlineAt } satisfies UnpaidNotice)).run();
  const saved = await db.prepare('SELECT summary FROM billing_events WHERE id=?').bind(id).first<{ summary: string }>();
  return JSON.parse(saved!.summary) as UnpaidNotice;
}

/** 会社に1つだけ出す。どの店のベルに置くかは、いちばん先につないだLINEで決める。 */
export async function ringBillingFailure(db: D1Database, tenantId: string, notice: UnpaidNotice,
  phase: 'failed' | 'day_six' | 'suspended' | 'recovered'): Promise<boolean> {
  if (phase === 'recovered') return false;
  const line = await db.prepare(`SELECT line_account_id FROM musubo_line_usage
    WHERE tenant_id=? AND status IN ('active','ending') ORDER BY activated_at,line_account_id LIMIT 1`)
    .bind(tenantId).first<{ line_account_id: string }>();
  if (!line) return false;
  const deadline = mailJstDate(notice.graceDeadlineAt, true);
  const amount = mailMoney(notice.amountYen);
  const [title, body] = phase === 'failed'
    ? [`${amount}のお支払いができませんでした`, `${deadline}までにお支払いください。過ぎると、配信などが止まります。`]
    : phase === 'day_six' ? ['明日、配信などが止まります', `${deadline}までに、${amount}をお支払いください。`]
      : ['配信などを止めています', `${amount}をお支払いいただくと、すぐに戻ります。`];
  const created = await createNotificationOnce(db, { eventType: BILLING_BELL_EVENT, title, body, channel: 'dashboard',
    metadata: { tenantId, invoiceId: notice.episode, phase, amountYen: notice.amountYen },
    sameKeys: ['invoiceId', 'phase'], lineAccountId: line.line_account_id, category: 'error' });
  // 書いている間に支払いが済んだ時は、すぐに直す。
  if (created) await settleBillingBell(db, tenantId);
  return created;
}

/** 未払いが無くなったら、残っている知らせを1つにまとめて「支払い済み」に変える。 */
export async function settleBillingBell(db: D1Database, tenantId: string): Promise<void> {
  const episode = await db.prepare(`SELECT e.summary AS invoice,i.status,
      EXISTS (SELECT 1 FROM billing_invoices WHERE tenant_id=e.tenant_id AND subscription_id IS NOT NULL AND ${STILL_UNPAID}) AS unpaid
    FROM billing_events e LEFT JOIN billing_invoices i ON i.id=e.summary WHERE e.id=? AND e.summary<>'settled'`)
    .bind(episodeId(tenantId)).first<{ invoice: string; status: string | null; unpaid: number }>();
  if (!episode || episode.unpaid) return;
  const mine = `event_type=? AND category='error'
    AND CASE WHEN json_valid(metadata) THEN json_extract(metadata,'$.tenantId') END=?`;
  const latest = await db.prepare(`SELECT id,CASE WHEN json_valid(metadata) THEN json_extract(metadata,'$.amountYen') END AS amount
    FROM notifications WHERE ${mine} ORDER BY created_at DESC,rowid DESC LIMIT 1`)
    .bind(BILLING_BELL_EVENT, tenantId).first<{ id: string; amount: number }>();
  const statements: D1PreparedStatement[] = [];
  if (latest) {
    const paid = episode.status === 'paid';
    statements.push(
      // 前の時期の知らせは一覧から外し、同じ文が並ばないようにする。
      db.prepare(`UPDATE notifications SET channel='settled',category='update' WHERE ${mine} AND id<>?`)
        .bind(BILLING_BELL_EVENT, tenantId, latest.id),
      db.prepare("UPDATE notifications SET title=?,body=?,category='update' WHERE id=?").bind(
        paid ? `${mailMoney(latest.amount)}：支払い済み` : 'お支払いは要らなくなりました',
        paid ? 'お支払いを確認しました。いつもどおり使えます。' : '未払いの請求は取り消されました。', latest.id));
  }
  statements.push(db.prepare("UPDATE billing_events SET summary='settled' WHERE id=?").bind(episodeId(tenantId)));
  await db.batch(statements);
}

/** 請求の取り消しなど、入金のメールを通らずに未払いが無くなった分を直す。 */
export async function sweepSettledBillingBells(db: D1Database): Promise<void> {
  const rows = await db.prepare(`SELECT e.tenant_id FROM billing_events e WHERE e.type='musubo.unpaid' AND e.summary<>'settled'
    AND NOT EXISTS (SELECT 1 FROM billing_invoices WHERE tenant_id=e.tenant_id AND subscription_id IS NOT NULL AND ${STILL_UNPAID})
    LIMIT 50`).all<{ tenant_id: string }>();
  for (const row of rows.results ?? []) await settleBillingBell(db, row.tenant_id);
}
