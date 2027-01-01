/*
 * 店の一覧で選んでいるフォルダを、作成画面へ引き継ぐための URL 組み立てと照合。
 * 「すべて」「未分類」では引き継がず、フォルダを選んでいるときだけクエリに載せる。
 * 保存先の種類が異なる作成画面へ移る場合も、同じ名前のフォルダがあれば選べるよう名前も添える。
 */

export interface CreateFolderSelection {
  id?: string | null
  name?: string | null
}

/** 作成画面の URL に、一覧で選んでいるフォルダの指定を添える。 */
export function withCreateFolder(href: string, folder?: CreateFolderSelection | null): string {
  const id = folder?.id?.trim() || ''
  const name = folder?.name?.trim() || ''
  if (!id && !name) return href
  const [pathAndQuery, hash = ''] = href.split('#')
  const [path, rawQuery = ''] = pathAndQuery.split('?')
  const params = new URLSearchParams(rawQuery)
  if (id) params.set('folder', id)
  if (name) params.set('folderName', name)
  const search = params.toString()
  const withQuery = search ? `${path}?${search}` : path
  return hash ? `${withQuery}#${hash}` : withQuery
}

/** 読み込んだフォルダ一覧から、引き継いだ ID または同名のフォルダを探す。無ければ null。 */
export function resolveInheritedFolder<T extends { id: string; name: string }>(
  folders: ReadonlyArray<T>,
  requestedId?: string | null,
  requestedName?: string | null,
): T | null {
  const id = requestedId?.trim() || ''
  const name = requestedName?.trim() || ''
  if (!id && !name) return null
  if (id) {
    const byId = folders.find((folder) => folder.id === id)
    if (byId) return byId
  }
  if (name) {
    const byName = folders.find((folder) => folder.name === name)
    if (byName) return byName
  }
  return null
}
