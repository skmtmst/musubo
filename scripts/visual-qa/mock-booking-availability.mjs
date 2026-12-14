/** 空き枠の単件・一括の応答形を保つ撮影用アダプタ。 */
export function mockBookingAvailability(query, fixtures) {
  const availability = query.get('apply_store_rules') === '1'
    ? fixtures.rules
    : (query.get('from') ?? '') >= '2026-10-01' ? fixtures.october : fixtures.default
  const menuIds = query.get('menu_ids')
  return menuIds === null ? availability : {
    by_menu: [...new Set(menuIds.split(',').map(id => id.trim()).filter(Boolean))]
      .map(menu_id => ({menu_id,...availability})),
  }
}
