import { CHAT_SUPPORT_STATUS } from '@line-crm/shared'

const SEEDED_DONE_NAME = '解決済'
/** 全部の店で共有する初めからのマークの ID。 */
const SHARED_DONE_ID = 'mark_done'
/** 店ごとに用意する初めからのマークの ID の頭。後ろに店の ID が付く。店が自分で作るマークの ID はこの形にならない。 */
const ACCOUNT_DONE_ID_PREFIX = 'mark_done_'
/** この日から、店ごとのマークは「対応済み」で始まる。以後の店の「解決済」は、店が付けた名前。 */
const ACCOUNT_DONE_RENAMED_ON = '2026-12-06'

type NamedMark = { id: string; name: string; createdAt?: string; storedName?: string }

function startedAsSeededDone(mark: NamedMark): boolean {
  if (mark.id === SHARED_DONE_ID) return true
  return mark.id.startsWith(ACCOUNT_DONE_ID_PREFIX) && Boolean(mark.createdAt) && mark.createdAt! < ACCOUNT_DONE_RENAMED_ON
}

/**
 * 初めから入っている「終わった」の対応マークを、受信箱と同じ言葉（対応済み）で見せる。
 * name は画面に出す名前、storedName はデータの名前（見せる言葉と違う時だけ）。
 * 初めからの物かは ID と作られた日だけで見分ける。色や言葉が同じでも、店が付けた名前はそのまま出す。
 */
export function withSupportMarkLabel<T extends NamedMark>(mark: T): T & { storedName?: string } {
  if (mark?.name !== SEEDED_DONE_NAME || !startedAsSeededDone(mark)) return mark
  return { ...mark, name: CHAT_SUPPORT_STATUS.resolved.label, storedName: mark.name }
}

/** 保存する名前。見せている名前のままなら、データの名前を変えない。 */
export function supportMarkNameToSave(mark: Pick<NamedMark, 'name' | 'storedName'> | null | undefined, typed: string): string {
  const name = typed.trim()
  return mark?.storedName && name === mark.name ? mark.storedName : name
}
