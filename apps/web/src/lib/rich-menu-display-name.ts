/** LINE 側の名前が、運用者の付けた名前ではなく内部の番号のときに真（公開の内部名 lhm:… や UUID・LINE の richmenu-…）。 */
export function isInternalRichMenuName(name: string | null | undefined): boolean {
  const value = name?.trim() ?? ''
  if (!value) return true
  return /^lhm:/i.test(value)
    || /^richmenu-[0-9a-f]{16,}$/i.test(value)
    || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
}

/**
 * 友だちに出ているリッチメニューの、運用者に分かる名前。内部の番号は出さない。
 * - 全員に出しているメニュー：「みんなと同じ（名前）」、名前が読めなければ「みんなと同じメニュー」
 * - 個別のメニュー：名前、読めなければ「名前のないメニュー」
 * - 出ていない：「設定なし」
 */
export function richMenuDisplayName(menu: { id: string | null; name: string | null; isDefault: boolean } | null | undefined): string {
  if (!menu?.id) return '設定なし'
  const readable = isInternalRichMenuName(menu.name) ? null : menu.name!.trim()
  if (menu.isDefault) return readable ? `みんなと同じ（${readable}）` : 'みんなと同じメニュー'
  return readable ?? '名前のないメニュー'
}
