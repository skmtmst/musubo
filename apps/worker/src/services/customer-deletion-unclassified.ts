/** 他人の情報が混在し得るJSONは、本人の削除を確定する前に管理者の確認へ回す。 */
export function unclassifiedCustomerChecks(scopeJson:string):string[] {
  return [
    ['outgoing_webhook_deliveries','line_account_id','body_json'],
    ['webhook_interaction_logs','line_account_id','request_body_json'],
    ['ai_inputs','account_id','items_json'],
  ].map(([table,account,column])=>`SELECT 1 FROM ${table} source
    WHERE source.${account} IN (SELECT value FROM json_each(${scopeJson}))
      AND EXISTS (SELECT 1 FROM json_tree(CASE WHEN json_valid(source.${column}) THEN source.${column} ELSE '{}' END) person
        WHERE person.type='text' AND (person.atom=?1 OR (?2<>'' AND person.atom=?2)))`);
}
