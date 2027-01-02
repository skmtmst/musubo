/** 店舗の入口と機能設定が共通で参照する、運営専用の項目。権限判定には使わない。 */
const OPERATOR_MENU_IDS = new Set(['emergency'])
export function storeMenuItemVisible(item: { id: string }, operator: boolean): boolean {
  return operator || !OPERATOR_MENU_IDS.has(item.id)
}
