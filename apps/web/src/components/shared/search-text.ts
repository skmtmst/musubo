/** 候補を探す時の文字のそろえ方。ひらがな・カタカナ、全角・半角、大文字・小文字の違いで見つからないのを防ぐ。 */
export function searchText(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/[\u30a1-\u30f6]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0x60))
}
