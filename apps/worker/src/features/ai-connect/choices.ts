import type { AiChoiceSource, AiChoices, AiField, AiScreen } from '@line-crm/shared';

/** 選ぶ欄に出す呼び名。渡すのは名前だけで、お客さまの情報は読まない。 */
const NAMES: Record<AiChoiceSource, string> = {
  tags: "SELECT name FROM tags WHERE line_account_id=? AND status='active' ORDER BY display_order,name LIMIT 200",
  restaurantFloors: 'SELECT f.name FROM rt_floors f JOIN rt_stores s ON s.id=f.store_id WHERE s.line_account_id=? AND f.archived_at IS NULL ORDER BY f.sort_order,f.name LIMIT 100',
  bookingMenus: 'SELECT name FROM menus WHERE line_account_id=? AND deleted_at IS NULL AND is_active=1 ORDER BY sort_order,name LIMIT 200',
  bookingStaff: 'SELECT display_name name FROM staff WHERE line_account_id=? AND deleted_at IS NULL AND is_active=1 ORDER BY sort_order,display_name LIMIT 200',
};

function sourcesOf(fields: readonly AiField[]): AiChoiceSource[] {
  return fields.flatMap((field) => field.kind === 'source' ? [field.source] : field.kind === 'list' ? sourcesOf(field.fields) : []);
}

/** その画面で選べる物だけを読む。関係の無い名前は AI へ渡さない。 */
export async function choicesFor(db: D1Database, accountId: string, screen: AiScreen): Promise<AiChoices> {
  const sources = [...new Set(sourcesOf(screen.fields))];
  const lists = await Promise.all(sources.map((source) => db.prepare(NAMES[source]).bind(accountId).all<{ name: string }>()));
  return Object.fromEntries(sources.map((source, index) => [source, lists[index]!.results.map((row) => row.name)]));
}
