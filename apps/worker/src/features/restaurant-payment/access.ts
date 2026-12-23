/** HTTPと定期回復の両方で、統括の飲食店パックまたは選択済み飲食店スタイルを検査する。 */
export function restaurantPaymentFeatureFence(db:D1Database,account:string){return db.prepare(`SELECT json(CASE WHEN EXISTS(
 SELECT 1 FROM line_accounts a JOIN tenants t ON t.id=a.tenant_id WHERE a.id=? AND a.is_active=1 AND t.status='active' AND (
 EXISTS(SELECT 1 FROM json_each(CASE WHEN json_valid(t.feature_packs) THEN t.feature_packs ELSE '[]' END) pack WHERE pack.value='restaurant')
 OR (a.archived_at IS NULL AND EXISTS(SELECT 1 FROM account_styles s WHERE s.line_account_id=a.id AND s.style='restaurant' AND s.selection_mode='configured' AND s.selected_at IS NOT NULL)))) THEN 'true' ELSE 'restaurant_payment_feature_disabled' END)`).bind(account);}
