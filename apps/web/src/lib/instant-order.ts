/**
 * 時刻の早い順。予約サイトから届いた予約は「11:00+09:00」、ほかは「02:00Z」の形で入っているので、
 * 文字のまま比べると順番が入れ替わる。必ず時刻に直して比べる。
 */
export const compareInstant = (a: string, b: string): number => Date.parse(a) - Date.parse(b)
