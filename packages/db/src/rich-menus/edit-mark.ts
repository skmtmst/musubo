/**
 * 公開中のメニューを直すための「控え」。
 *
 * LINE に出ている形は、公開し直すまで変えない。直している内容は、元の番号に印を付けた
 * 1つの下書きに持ち、公開した時に元のメニューへ写す。面とタブの番号も元の番号に印を付けるので、
 * 写した後も、押された回数の記録と、ほかの設定からの参照が途切れない。
 */
export const EDIT_MARK = 'edit-';
/** 一覧・候補・配布など、控えを1つのメニューとして見せてはいけない問い合わせの条件。 */
export const RICH_MENU_NOT_EDIT_SQL = (column: string) => `${column} NOT LIKE '${EDIT_MARK}%'`;
export const richMenuEditId = (groupId: string) => `${EDIT_MARK}${groupId}`;
/** 控えの番号なら、元のメニューの番号。控えでなければ null。 */
export const editedRichMenuId = (id: string) => id.startsWith(EDIT_MARK) ? id.slice(EDIT_MARK.length) : null;
export const originalRichMenuId = (id: string) => editedRichMenuId(id) ?? id;
