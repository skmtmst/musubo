/** 紹介者の金融参照を保持し、本人の識別情報と操作の入口を取り除く。 */
export function anonymizeAffiliates(db:D1Database, rows:Array<Record<string,unknown>>):D1PreparedStatement[]{
 const statements:D1PreparedStatement[]=[];
 for(const affiliate of rows){
  const id=String(affiliate.id), code=`deleted-affiliate:${id}`;
  // 旧形式も成果の会社と店が一致する場合だけ番号を補う。
  statements.push(db.prepare(`UPDATE conversion_events SET affiliate_id=?1 WHERE affiliate_id IS NULL AND affiliate_code=?2
    AND (tenant_id IS NULL OR tenant_id=?3) AND EXISTS(SELECT 1 FROM conversion_points cp JOIN line_accounts la ON la.id=cp.line_account_id WHERE cp.id=conversion_events.conversion_point_id AND cp.line_account_id=?4 AND la.tenant_id=?3)
    AND NOT EXISTS(SELECT 1 FROM affiliate_reward_calculations calc WHERE calc.conversion_event_id=conversion_events.id AND (calc.affiliate_id<>?1 OR calc.organization_id<>?3 OR calc.line_account_id<>?4))`).bind(id,affiliate.code,affiliate.tenant_id,affiliate.line_account_id));
  statements.push(db.prepare(`UPDATE conversion_events SET affiliate_code=?2 WHERE affiliate_id=?1`).bind(id,code));
  statements.push(db.prepare(`UPDATE conversion_events SET attributed_ref_code='deleted-affiliate-link:' || (SELECT id FROM affiliate_links WHERE ref_code=conversion_events.attributed_ref_code AND affiliate_id=?1)
    WHERE affiliate_id=?1 AND attributed_ref_code IN (SELECT ref_code FROM affiliate_links WHERE affiliate_id=?1)`).bind(id));
  statements.push(db.prepare(`UPDATE conversion_events SET attributed_ref_code=?2 WHERE affiliate_id=?1 AND attributed_ref_code=?3`).bind(id,code,affiliate.code));
  statements.push(db.prepare(`UPDATE affiliate_attribution_decisions SET
    ref_code=CASE WHEN ref_code IN (SELECT ref_code FROM affiliate_links WHERE affiliate_id=?1) THEN 'deleted-affiliate-link:' || (SELECT id FROM affiliate_links WHERE ref_code=affiliate_attribution_decisions.ref_code AND affiliate_id=?1) WHEN affiliate_id=?1 AND ref_code=?3 THEN ?2 ELSE ref_code END,
    candidates_json=(SELECT json_group_array(json(CASE WHEN json_extract(value,'$.affiliateId')=?1 THEN json_set(value,'$.affiliateName','削除済みの紹介者','$.refCode','') ELSE value END)) FROM json_each(candidates_json))
    WHERE affiliate_id=?1 OR EXISTS(SELECT 1 FROM json_each(candidates_json) WHERE json_extract(value,'$.affiliateId')=?1)`).bind(id,code,affiliate.code));
  // すでに作られた銀行用ファイルも口座を含むため、ダウンロードを失効させる。
  statements.push(db.prepare(`UPDATE affiliate_payout_batches SET export_object_key=NULL,download_token_hash=NULL,file_checksum=NULL,export_expires_at=NULL
    WHERE id IN (SELECT batch_id FROM affiliate_payout_batch_lines WHERE affiliate_id=?)`).bind(id));
  statements.push(db.prepare(`UPDATE affiliate_payout_batch_lines SET bank_code='',bank_name='',branch_code='',branch_name='',account_number_encrypted='',account_last4='',account_holder_name='' WHERE affiliate_id=?`).bind(id));
  statements.push(db.prepare(`UPDATE affiliate_payout_results SET external_reference=NULL WHERE affiliate_id=?`).bind(id));
  // 明細は自由記入の値を持ち越さず、金額・日付・番号と支払い済みの登録名だけを残す。
  statements.push(db.prepare(`UPDATE affiliate_statements SET snapshot_json=json_object(
    'affiliateId',?1,'affiliateName',CASE WHEN total_amount_minor>0 AND (SELECT COALESCE(SUM(r.paid_amount_minor),0) FROM affiliate_payout_results r JOIN affiliate_payout_batches b ON b.id=r.batch_id WHERE r.affiliate_id=?1 AND r.result='paid' AND b.settlement_id=affiliate_statements.settlement_id)>=total_amount_minor THEN ?2 ELSE '' END,
    'settlementId',settlement_id,'totalAmount',total_amount_minor,'createdAt',created_at,
    'periodFrom',(SELECT period_from FROM affiliate_settlements WHERE id=affiliate_statements.settlement_id),'periodTo',(SELECT period_to FROM affiliate_settlements WHERE id=affiliate_statements.settlement_id),
    'grossAmount',CASE WHEN json_type(CASE WHEN json_valid(snapshot_json) THEN snapshot_json ELSE '{}' END,'$.grossAmount') IN ('integer','real') THEN json_extract(snapshot_json,'$.grossAmount') ELSE NULL END,'deductionAmount',CASE WHEN json_type(CASE WHEN json_valid(snapshot_json) THEN snapshot_json ELSE '{}' END,'$.deductionAmount') IN ('integer','real') THEN json_extract(snapshot_json,'$.deductionAmount') ELSE NULL END,
    'returnedAmount',CASE WHEN json_type(CASE WHEN json_valid(snapshot_json) THEN snapshot_json ELSE '{}' END,'$.returnedAmount') IN ('integer','real') THEN json_extract(snapshot_json,'$.returnedAmount') ELSE NULL END,'currency','JPY'),
    pdf_object_key='',file_checksum=NULL WHERE affiliate_id=?1`).bind(id,affiliate.name));
  statements.push(db.prepare(`UPDATE affiliate_adjustments SET reason='' WHERE affiliate_id=?`).bind(id));
  statements.push(db.prepare(`UPDATE friends SET ref_code=CASE WHEN ref_code IN (SELECT ref_code FROM affiliate_links WHERE affiliate_id=?1 AND line_account_id=?2) THEN 'deleted-affiliate-link:' || (SELECT id FROM affiliate_links WHERE affiliate_id=?1 AND ref_code=friends.ref_code) ELSE ref_code END,
    last_ref_code=CASE WHEN last_ref_code IN (SELECT ref_code FROM affiliate_links WHERE affiliate_id=?1 AND line_account_id=?2) THEN 'deleted-affiliate-link:' || (SELECT id FROM affiliate_links WHERE affiliate_id=?1 AND ref_code=friends.last_ref_code) ELSE last_ref_code END
    WHERE line_account_id=?2 AND EXISTS(SELECT 1 FROM line_accounts WHERE id=?2 AND tenant_id=?3)`).bind(id,affiliate.line_account_id,affiliate.tenant_id));
  statements.push(db.prepare(`UPDATE ref_tracking SET ref_code='deleted-affiliate-link:' || (SELECT id FROM affiliate_links WHERE affiliate_id=?1 AND ref_code=ref_tracking.ref_code)
    WHERE line_account_id=?2 AND ref_code IN (SELECT ref_code FROM affiliate_links WHERE affiliate_id=?1 AND line_account_id=?2)
    AND EXISTS(SELECT 1 FROM line_accounts WHERE id=?2 AND tenant_id=?3)`).bind(id,affiliate.line_account_id,affiliate.tenant_id));
  statements.push(db.prepare(`UPDATE affiliate_links SET ref_code='deleted-affiliate-link:' || id,label=NULL,is_active=0,operation_id=NULL WHERE affiliate_id=?`).bind(id));
  statements.push(db.prepare(`UPDATE affiliates SET name='削除済みの紹介者',code=?,friend_id=NULL,email=NULL,payout_cycle=NULL,notify_on_conversion=0,is_active=0,operation_id=NULL,folder_id=NULL WHERE id=?`).bind(code,id));
 }
 return statements;
}
