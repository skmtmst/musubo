/*
 * 処理の見出しで「どれに」を言う所を1か所にまとめる。
 * シナリオの処理と自動応答の処理の両方がここを使い、同じ状態を同じ言い方で出す。
 *
 * 状態は6つ。
 * - 選ばれていない：保存値が空。
 * - 読み込み中・読めない：候補がまだ無い／取れなかった。消えたとは言わない。
 * - 機能を使っていない：その店で機能が切ってある。消えたとは言わない。
 * - 消えている：候補を読めたのに、保存した対象が無い。
 * - 保管中：候補にあるが保管中。
 * - ある：候補にあって使える。
 * 候補の状態を渡さない画面（保存した名前だけを持つ本部の型など）で候補に無い時は、名前を言わず動きだけ言う。
 */

/** 1種類の候補の読み込みの状態。off はその店で機能を使っていない。 */
export type CandidateStatus = 'loading' | 'ready' | 'error' | 'off'

export type ActionTargetState = 'unselected' | 'loading' | 'error' | 'off' | 'gone' | 'archived' | 'present' | 'unnamed'

export type ActionTargetEntry = { state: ActionTargetState; name?: string }

/** 保存した対象1つの状態を、候補とその読み込みの状態から決める。 */
export function actionTargetState(
  id: unknown,
  item: { name: string; status?: string | null } | undefined,
  status: CandidateStatus | undefined,
): ActionTargetEntry {
  if (typeof id !== 'string' || id.length === 0) return { state: 'unselected' }
  if (item) return { state: item.status === 'archived' ? 'archived' : 'present', name: item.name }
  if (status === 'loading' || status === 'error' || status === 'off') return { state: status }
  return { state: status === 'ready' ? 'gone' : 'unnamed' }
}

/** 状態ごとの「どれに」の言い方。 */
export function actionTargetPhrase(noun: string, state: Exclude<ActionTargetState, 'present' | 'archived' | 'unnamed'>): string {
  switch (state) {
    case 'unselected': return `${noun}未選択`
    case 'loading': return `${noun}の名前を読み込んでいます`
    case 'error': return `${noun}の名前を読み込めませんでした`
    case 'off': return `${noun}の機能を使っていないため名前を出せません`
    case 'gone': return `選んだ${noun}が見つかりません`
  }
}

/**
 * 処理の見出しを返す。
 * entries は保存した対象（複数選べる種類は選んだ数だけ）。
 * 全部が「ある」か「保管中」の時だけ名前で言い、describe があればその文にする。
 */
export function actionTargetHeading({ verb, noun, entries, describe }: {
  verb: string
  noun: string
  entries: readonly ActionTargetEntry[]
  describe?: (quotedNames: string) => string
}): string {
  const chosen = entries.filter((entry) => entry.state !== 'unselected')
  if (chosen.length === 0) return `${verb}（${actionTargetPhrase(noun, 'unselected')}）`
  for (const state of ['loading', 'error', 'off'] as const) {
    if (chosen.some((entry) => entry.state === state)) return `${verb}（${actionTargetPhrase(noun, state)}）`
  }
  if (chosen.some((entry) => entry.state === 'unnamed')) return verb
  if (chosen.every((entry) => entry.state === 'gone')) return `${verb}（${actionTargetPhrase(noun, 'gone')}）`
  const names = chosen.map((entry) => entry.state === 'gone' ? `見つからない${noun}`
    : entry.state === 'archived' ? `${entry.name}（保管中）` : entry.name ?? '')
  const quoted = `「${names.join('・')}」`
  return describe ? describe(quoted) : `${verb}${quoted}`
}

/**
 * 「行うことを足す」の種類ごとの押せる・押せない。その種類が使う候補だけを見る。
 * 別の種類がまだ読み込み中・失敗でも、この種類の候補が読めていれば足せる。
 */
export function actionChoiceAvailability(noun: string, status: CandidateStatus | undefined): { disabled: boolean; disabledReason?: string } {
  if (status === 'loading') return { disabled: true, disabledReason: `${noun}の候補を読み込み中です` }
  if (status === 'error') return { disabled: true, disabledReason: `${noun}の候補を読み込めませんでした。もう一度読み込んでから選んでください` }
  if (status === 'off') return { disabled: true, disabledReason: `${noun}の機能を使っていないため選べません` }
  return { disabled: false }
}
