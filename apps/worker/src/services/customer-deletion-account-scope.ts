/** 本人の移動実績と現在の会社が一致する店舗だけを対象にする。 */
export async function customerDeletionAccounts(db:D1Database,target:{kind:string;id:string;accountId:string|null}) {
  const bookingAccounts = new Set([target.accountId]);
    if (target.kind === 'friend_data') {
      const moved = await db.prepare(`SELECT m.from_account_id, m.to_account_id,
        (src.id IS NOT NULL AND dst.id IS NOT NULL AND current.id IS NOT NULL
          AND m.tenant_id=COALESCE(current.tenant_id,'00000000-0000-4000-8000-000000000001')
          AND COALESCE(src.tenant_id,'00000000-0000-4000-8000-000000000001')=m.tenant_id
          AND COALESCE(dst.tenant_id,'00000000-0000-4000-8000-000000000001')=m.tenant_id) AS valid
        FROM account_handover_moves m
        LEFT JOIN line_accounts src ON src.id=m.from_account_id
        LEFT JOIN line_accounts dst ON dst.id=m.to_account_id
        LEFT JOIN line_accounts current ON current.id=?2
        WHERE m.friend_id=?1`)
        .bind(target.id,target.accountId).all<{from_account_id:string;to_account_id:string;valid:number}>();
      if(moved.results.some(row=>row.valid!==1)) return null;
      for (const row of moved.results) { bookingAccounts.add(row.from_account_id); bookingAccounts.add(row.to_account_id); }
    }
  return bookingAccounts;
}

export function customerDeletionAccountScope(bookingAccounts:Set<string|null>) {
  // 一覧をUTF-8の16進リテラルにし、SQL構文と番号付きバインドを混ぜない。
  const scopeJson = "CAST(X'" + Array.from(new TextEncoder().encode(JSON.stringify([...bookingAccounts])), byte => byte.toString(16).padStart(2, '0')).join('') + "' AS TEXT)";
  const acrossAccounts = (condition: string) => !condition.includes('?3') ? condition : `EXISTS (SELECT 1 FROM (SELECT value AS account_id FROM json_each(${scopeJson})) deletion_scope WHERE ${condition.replace(/\?3/g, 'deletion_scope.account_id')}) AND ?3 IS ?3`;
  return {scopeJson,acrossAccounts};
}
