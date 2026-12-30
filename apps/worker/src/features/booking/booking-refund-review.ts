/** 匿名化後の返金不能は成功にせず、個人情報を含まない要対応として保持する。 */
export async function requireCustomerRefundReview(db:D1Database,paymentId:string,accountId:string):Promise<void> {
  const message='要対応：匿名化後の返金を確認してください';
  await db.batch([
    db.prepare(`INSERT INTO operation_audit(id,target_kind,target_id,action,actor_id,detail_json)
      SELECT 'refund-review:'||p.id,'booking_payment',p.id,'refund_review_required','system:refund',
        json_object('accountId',p.line_account_id,'code','customer_redacted_refund_review_required','status','requires_review')
      FROM booking_payments p WHERE p.id=? AND p.line_account_id=? AND p.customer_redacted_at IS NOT NULL
        AND p.status='paid' AND p.refunded_amount<p.amount
      ON CONFLICT(id) DO UPDATE SET action='refund_review_required',detail_json=excluded.detail_json`)
      .bind(paymentId,accountId),
    db.prepare(`UPDATE booking_payments SET action_reason=?,actor_label=NULL
      WHERE id=? AND line_account_id=? AND customer_redacted_at IS NOT NULL AND status='paid' AND refunded_amount<amount`)
      .bind(message,paymentId,accountId),
  ]);
}

/** 運用者が未処理を確認する口。領収書・名前・連絡先は返さない。 */
export async function customerRefundReviews(db:D1Database,accountId:string) {
  const rows = (await db.prepare(`SELECT COUNT(*) OVER() AS total,p.id AS paymentId,'requires_review' AS status,
      'customer_redacted_refund_review_required' AS code,p.amount,p.refunded_amount AS refundedAmount,p.currency
    FROM operation_audit a JOIN booking_payments p ON p.id=a.target_id
    WHERE a.target_kind='booking_payment' AND a.action='refund_review_required' AND p.line_account_id=?
      AND json_valid(a.detail_json) AND json_extract(a.detail_json,'$.accountId')=p.line_account_id
      AND p.customer_redacted_at IS NOT NULL
      AND p.status='paid' AND p.refunded_amount<p.amount ORDER BY a.created_at,a.id LIMIT 100`).bind(accountId)
    .all<{total:number;paymentId:string;status:string;code:string;amount:number;refundedAmount:number;currency:string}>()).results;
  return { total: rows[0]?.total ?? 0, items: rows.map(({total: _total, ...item}) => item) };
}
