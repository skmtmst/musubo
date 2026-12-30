/** 紹介者の金融参照を保持し、本人の識別情報と操作の入口を取り除く。 */
export function anonymizeAffiliates(db:D1Database, rows:Array<Record<string,unknown>>):D1PreparedStatement[]{
 const statements:D1PreparedStatement[]=[];
 for(const affiliate of rows){
  const id=String(affiliate.id), code=`deleted-affiliate:${id}`;
  // 旧形式は計算の会社・店・紹介者が一致する場合だけ番号を補う。
  statements.push(db.prepare(`UPDATE conversion_events SET affiliate_id=?1 WHERE affiliate_id IS NULL AND affiliate_code=?2
    AND EXISTS(SELECT 1 FROM affiliate_reward_calculations calc WHERE calc.conversion_event_id=conversion_events.id
      AND calc.affiliate_id=?1 AND calc.organization_id=?3 AND calc.line_account_id=?4)
    AND (tenant_id IS NULL OR tenant_id=?3)`).bind(id,affiliate.code,affiliate.tenant_id,affiliate.line_account_id));
  statements.push(db.prepare(`UPDATE conversion_events SET affiliate_code=?2 WHERE affiliate_id=?1`).bind(id,code));
  statements.push(db.prepare(`UPDATE conversion_events SET attributed_ref_code='deleted-affiliate-link:' || (SELECT id FROM affiliate_links WHERE ref_code=conversion_events.attributed_ref_code AND affiliate_id=?1)
    WHERE affiliate_id=?1 AND attributed_ref_code IN (SELECT ref_code FROM affiliate_links WHERE affiliate_id=?1)`).bind(id));
  statements.push(db.prepare(`UPDATE conversion_events SET attributed_ref_code=?2 WHERE affiliate_id=?1 AND attributed_ref_code=?3`).bind(id,code,affiliate.code));
  statements.push(db.prepare(`UPDATE affiliate_attribution_decisions SET
    ref_code=CASE WHEN ref_code IN (SELECT ref_code FROM affiliate_links WHERE affiliate_id=?1) THEN 'deleted-affiliate-link:' || (SELECT id FROM affiliate_links WHERE ref_code=affiliate_attribution_decisions.ref_code AND affiliate_id=?1) WHEN affiliate_id=?1 AND ref_code=?3 THEN ?2 ELSE ref_code END,
    candidates_json=(SELECT json_group_array(json(CASE WHEN json_extract(value,'$.affiliateId')=?1 THEN json_set(value,'$.affiliateName','削除済みの紹介者','$.refCode','') ELSE value END)) FROM json_each(candidates_json))
    WHERE affiliate_id=?1 OR EXISTS(SELECT 1 FROM json_each(candidates_json) WHERE json_extract(value,'$.affiliateId')=?1)`).bind(id,code,affiliate.code));
  statements.push(db.prepare(`UPDATE affiliate_links SET ref_code='deleted-affiliate-link:' || id,label=NULL,is_active=0,operation_id=NULL WHERE affiliate_id=?`).bind(id));
  statements.push(db.prepare(`UPDATE affiliates SET name='削除済みの紹介者',code=?,friend_id=NULL,email=NULL,payout_cycle=NULL,notify_on_conversion=0,is_active=0,operation_id=NULL,folder_id=NULL WHERE id=?`).bind(code,id));
 }
 return statements;
}
