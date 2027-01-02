/** 使用中の配信・保存検索の入れ子条件を完全一致で照合する。 */
export function scenarioConditionDeleteGuard(idSql:string):string {
 return `NOT EXISTS (SELECT 1 FROM broadcasts b,json_tree(CASE WHEN json_valid(b.segment_conditions) THEN b.segment_conditions ELSE 'null' END) j WHERE b.status<>'sent' AND j.type='text' AND j.value=${idSql})
 AND NOT EXISTS (SELECT 1 FROM saved_searches s,json_tree(CASE WHEN json_valid(s.conditions_json) THEN s.conditions_json ELSE 'null' END) j WHERE j.type='text' AND j.value=${idSql})`;
}
