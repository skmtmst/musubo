import { getMusuboTenantBilling, getTenantBilling } from '@line-crm/db';
import type { WorkerBindings } from '../worker-bindings.js';
import { logger } from '@line-crm/shared/server';
import { mailOperators } from '../features/ops-notify/index.js';
import { mailJstDate, mailMoney } from './musubo-mail-layout.js';
import { musuboNoticeMailHtml } from './musubo-notice-mail.js';
import { sendPlainMail } from './plain-mail.js';
import { sendRecordedNotification } from './recorded-notification-send.js';
import { stripeApi, stripeExpandableId, type StripeDispute } from './stripe-api.js';

/** 人が見て決める事だけを、運営に1回だけメールで知らせる。 */
async function notifyOps(env: WorkerBindings, input: { sourceId: string; title: string; text: string;
  rows: Array<{ label: string; value: string }> }): Promise<void> {
  const subject = `【musubo 運営】${input.title}`;
  const body = [input.title, '', input.text, '', ...input.rows.map((row) => `${row.label}：${row.value}`)].join('\n');
  const html = musuboNoticeMailHtml({ eyebrow: '運営へのお知らせ', title: input.title, blocks: [
    { kind: 'text', text: input.text }, { kind: 'rows', title: '内容', rows: input.rows }] });
  const mail = { subject, body, ...(html ? { html } : {}) };
  // 1人でも届いていれば知らせは済み。全員に送れなかった時だけ、呼んだ側がやり直す。
  const { sent } = await mailOperators(env, mail, (recipient) => sendRecordedNotification(env.DB, { sourceId: input.sourceId, channel: 'email', recipient,
    payload: JSON.stringify({ subject, body }), send: () => sendPlainMail(env, { to: recipient, ...mail }) }));
  if (sent === 0) throw new Error('No operator address received the notice');
}

const tenantName = async (env: WorkerBindings, tenantId: string | null): Promise<string> =>
  (tenantId ? (await getTenantBilling(env.DB, tenantId))?.name : null) ?? '確かめられませんでした';

/** 解約の手続きをしていないのに、決済サービスの側で契約が消えた時。支払ってもらっても自動では戻らない。 */
export async function reportLostContract(env: WorkerBindings, tenantId: string, subscriptionId: string | null): Promise<void> {
  const billing = await getMusuboTenantBilling(env.DB, tenantId);
  if (!subscriptionId || !billing || billing.status === 'ended' || billing.termination_requested_at
    || ![billing.core_subscription_id, billing.options_subscription_id].includes(subscriptionId)) return;
  await notifyOps(env, { sourceId: `musubo-contract-lost:${subscriptionId}`, title: '請求の契約が消えています',
    text: '解約の手続きをしていないのに、決済サービスの側で契約が終わりました。このままでは、支払ってもらっても利用は戻りません。契約を作り直してください。',
    rows: [{ label: '契約者', value: await tenantName(env, tenantId) }] }).catch(() => logger.error('musubo_lost_contract_notice_failed'));
}

/** 支払いで戻った会社の請求を、1時間たっても始め直せない時。機能は使えているので、お客さまには伝わらない。 */
export async function reportStuckRestart(env: WorkerBindings, tenantId: string, since: string): Promise<void> {
  await notifyOps(env, { sourceId: `musubo-restart-stuck:${tenantId}:${since}`, title: '請求を始め直せていません',
    text: '支払いで戻った会社の請求が、まだ始まっていません。お客さまは使えていますが、利用料は請求されていません。友だちの数が取れているか、契約と見積もりが合っているかを確かめてください。自動でも続けて試しています。',
    rows: [{ label: '契約者', value: await tenantName(env, tenantId) }, { label: '始まり', value: mailJstDate(since, true) }] })
    .catch(() => logger.error('musubo_stuck_restart_notice_failed'));
}

export function readDispute(object: Record<string, unknown>): StripeDispute | null {
  const id = stripeExpandableId(object.id);
  if (!id || !Number.isSafeInteger(object.amount) || object.currency !== 'jpy' || typeof object.status !== 'string') return null;
  const evidence = object.evidence_details as { due_by?: unknown } | null | undefined;
  return { id, amount: object.amount as number, status: object.status,
    paymentIntentId: stripeExpandableId(object.payment_intent),
    dueBy: Number.isSafeInteger(evidence?.due_by) ? evidence!.due_by as number : null };
}

/** 異議申し立ては運営に知らせ、利用は止めない。負けたら、未払いとして別の支払いをお願いする。 */
export async function notifyDispute(env: WorkerBindings, dispute: StripeDispute, closed: boolean): Promise<string | null> {
  const intent = dispute.paymentIntentId ? await stripeApi.retrievePaymentIntent(env, dispute.paymentIntentId) : null;
  const invoiceId = stripeExpandableId(intent?.invoice);
  const invoice = invoiceId ? await env.DB.prepare('SELECT tenant_id,paid_at FROM billing_invoices WHERE id=?')
    .bind(invoiceId).first<{ tenant_id: string; paid_at: string | null }>() : null;
  // musuboの利用料ではない支払いは、ここでは扱わない。
  if (!invoice) return null;
  const lost = closed && dispute.status === 'lost';
  await notifyOps(env, { sourceId: `musubo-dispute:${dispute.id}:${closed ? dispute.status : 'opened'}`,
    title: !closed ? 'カード会社に、支払いへの異議がありました' : lost ? '異議申し立てで、支払いが取り消されました' : '異議申し立てが終わりました',
    text: !closed ? '期限までに、決済サービスの管理画面で返答してください。お客さまの利用は、止めずに続けています。'
      : lost ? '受け取った利用料は、お客さまに戻りました。未払いとして、別の方法での支払いをお願いしてください。利用は自動では止まりません。'
        : '支払いは、そのまま受け取れます。する事はありません。',
    rows: [{ label: '契約者', value: await tenantName(env, invoice.tenant_id) }, { label: '金額', value: mailMoney(dispute.amount) },
      ...(invoice.paid_at ? [{ label: 'お支払い日', value: mailJstDate(invoice.paid_at) }] : []),
      ...(!closed && dispute.dueBy ? [{ label: '返答の期限', value: mailJstDate(new Date(dispute.dueBy * 1000).toISOString(), true) }] : [])] });
  return invoice.tenant_id;
}
