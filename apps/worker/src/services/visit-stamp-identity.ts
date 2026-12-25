/** 同じ人の友だち。店のカードは統合した会員、共通カードはそれに加えて LINE のユーザーID（同じプロバイダーの店で同じになる）で見分ける。 */
function samePersonSql(card:string,friend:string):string {
  return `SELECT p.id FROM friends p WHERE p.id=${friend}
    UNION SELECT p.id FROM friends o JOIN friends p ON p.user_id=o.user_id WHERE o.id=${friend} AND COALESCE(o.user_id,'')<>''
    UNION SELECT p.id FROM friends o JOIN friends p ON p.line_platform_user_id=o.line_platform_user_id WHERE o.id=${friend}
      AND EXISTS(SELECT 1 FROM visit_stamp_cards g WHERE g.id=${card} AND g.group_policy_json IS NOT NULL)`;
}
/** その人の財布を持つ友だち。財布がまだ無ければ、カードの店の友だちのうち番号がいちばん小さい1人に決める。 */
export function stampSubjectSql(card:string,friend:string):string {
  return `COALESCE((SELECT w.friend_id FROM visit_stamp_wallets w WHERE w.card_id=${card} AND w.friend_id IN (${samePersonSql(card,friend)}) ORDER BY w.friend_id LIMIT 1),
    (SELECT f.id FROM friends f JOIN visit_stamp_card_accounts a ON a.line_account_id=f.line_account_id WHERE a.card_id=${card} AND f.id IN (${samePersonSql(card,friend)}) ORDER BY f.id LIMIT 1),${friend})`;
}
export async function canonicalStampFriend(db:D1Database,cardId:string,friendId:string):Promise<string> {
  return (await db.prepare(`SELECT ${stampSubjectSql('?1','?2')} AS id`).bind(cardId,friendId).first<{id:string}>())!.id;
}
