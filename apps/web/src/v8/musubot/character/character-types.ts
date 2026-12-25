export type MusubotFace = 'idle' | 'hello' | 'think' | 'solved' | 'trouble' | 'proud'

/** どれも同じ名前の動きが actor-moves.ts にある。 */
export type MusubotMove =
  'wave' | 'think' | 'proud' | 'trouble' | 'solved' | 'dodge' | 'niyari' | 'laugh'

export interface CornerCharacter {
  /** 会話の窓が開いている間は外へ出ない。閉じたら奥から歩いて戻る。 */
  setOpen(open: boolean): void
  /** 入力中などは大きく動かない。 */
  setBusy(busy: boolean): void
  /** 足元の様子が変わった時に呼ぶ。外にいて場所が無くなったら丸窓へ戻る。 */
  recheck(): void
  destroy(): void
}

export interface CornerCharacterOptions {
  /** 外へ出てよいか。wide は転がれる広さがあるか。 */
  canStepOut: (wide: boolean) => boolean
  random?: () => number
}

export interface StandCharacter {
  /** 会話の窓の上へ、下からせり上がってあいさつする。 */
  rise(): void
  /** loop の時は、次に呼ばれるまで同じ動きを続ける。 */
  play(move: MusubotMove, face: MusubotFace, loop?: boolean): void
  destroy(): void
}

export interface StandCharacterOptions {
  random?: () => number
}
