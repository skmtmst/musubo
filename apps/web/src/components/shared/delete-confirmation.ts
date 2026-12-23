/** 削除の対象名と実行の文言は、単件・一括ともこの口でそろえる。 */
export const deleteConfirmationTitle = (name: string) => `「${name}」を削除しますか？`
export function normalizeDeleteTitle(title: string): string {
  const quoted = title.match(/「(.+)」.*削除/)
  if (quoted) return deleteConfirmationTitle(quoted[1])
  const target = title.match(/^(.+?)を(?:まとめて)?削除/)
  if (!target) return title
  const name = /^\d+件$/.test(target[1]) ? `選択した${target[1]}` : target[1]
  return deleteConfirmationTitle(name)
}

/** 削除だけをする実行ボタン。「削除して移る」のように続きの動きがある文言は、そのまま見せる。 */
export const isDeleteConfirmation = (label: string) => /削除(?:する)?$/.test(label)
