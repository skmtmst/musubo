/**
 * 予約メモの読み書き。手動で入れたウォークインの予約は、メモの先頭の「ウォークイン」で
 * 来店の経路を見分ける。人に見せる・直してもらうのは、その後ろの本文だけにする。
 */
const WALK_IN_HEAD = /^ウォークイン(?:（予約なしの来店）)?[：:]?/

export function reservationMemo(note: string | null | undefined): string {
  return (note ?? '').trim().replace(WALK_IN_HEAD, '').trim()
}

/** 直した本文を保存の形へ戻す。ウォークインの印は残し、空なら null。 */
export function reservationNoteWithMemo(current: string | null | undefined, memo: string): string | null {
  const head = (current ?? '').trim().match(WALK_IN_HEAD)?.[0].replace(/[：:]$/, '') ?? ''
  const text = memo.trim()
  if (!head) return text || null
  return text ? `${head}：${text}` : head
}
