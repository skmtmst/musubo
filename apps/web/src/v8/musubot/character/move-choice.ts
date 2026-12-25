import { clamp } from './geometry'

/** 1つの動き。次に進むまで待つ秒数を yield する。 */
export type Move = Generator<number, void, void>

export type Place = 'inside' | 'outside' | 'stand'

export type MoveName =
  | 'still'
  | 'look'
  | 'yawn'
  | 'doze'
  | 'stretch'
  | 'hum'
  | 'scratch'
  | 'sneeze'
  | 'spin'
  | 'hop'
  | 'sit'
  | 'niyari'
  | 'proud'
  | 'dodge'
  | 'laugh'
  | 'zukko'
  | 'koro'
  | 'nozoki'
  | 'come'
  | 'awate'
  | 'travel'
  | 'rollin'
  | 'wave'
  | 'think'
  | 'solved'
  | 'trouble'

/** 気まぐれに始めてよい動きと、その起こりやすさ。丸窓の中では、窓からはみ出す動きをしない。 */
const LIKELIHOOD: Readonly<Record<Place, Partial<Record<MoveName, number>>>> = {
  inside: {
    look: 3,
    yawn: 1,
    doze: 1,
    stretch: 1.4,
    hum: 2.4,
    scratch: 1,
    sneeze: 0.8,
    spin: 1.6,
    sit: 0.8,
    still: 1,
    niyari: 1.6,
    proud: 0.9,
    nozoki: 1.2,
  },
  outside: {
    look: 3,
    yawn: 1,
    stretch: 1.4,
    hum: 2.4,
    scratch: 1,
    sneeze: 0.8,
    spin: 1.6,
    hop: 2.2,
    sit: 0.8,
    still: 1,
    niyari: 1.6,
    proud: 0.9,
    dodge: 0.8,
    laugh: 0.7,
    zukko: 0.7,
    koro: 2,
  },
  stand: {
    look: 3,
    yawn: 1,
    hum: 2.4,
    scratch: 1,
    stretch: 1.4,
    still: 1,
    niyari: 1.6,
    proud: 0.9,
  },
}

/** 大げさな動き。続くとうるさいので、次まで BIG_MOVE_REST 秒あける。 */
const BIG_MOVES = new Set<MoveName>(['laugh', 'zukko'])
export const isBigMove = (name: MoveName) => BIG_MOVES.has(name)
const BIG_MOVE_REST = 90

/** 入力中などに出さない、目を引く動き。 */
const LIVELY_MOVES = new Set<MoveName>([
  ...BIG_MOVES,
  'koro',
  'niyari',
  'nozoki',
  'hop',
  'spin',
  'sneeze',
])

export interface MoveSituation {
  place: Place
  /** 転がれる広さがあるか。 */
  wide: boolean
  lively: number
  /** 最後に居眠りから覚めてからの秒数。 */
  idleSeconds: number
  secondsSinceBigMove: number
  recent: readonly MoveName[]
}

function weightOf(name: MoveName, base: number, situation: MoveSituation) {
  const { wide, lively, idleSeconds, secondsSinceBigMove, recent } = situation
  const quiet = lively < 0.6
  if (quiet && LIVELY_MOVES.has(name)) return 0
  if (name === 'koro' && !wide) return 0
  if (isBigMove(name) && secondsSinceBigMove < BIG_MOVE_REST) return 0
  let weight = recent.includes(name) ? base * 0.08 : base
  if (name === 'hop') weight *= clamp(1.4 - idleSeconds / 60, 0.3, 1.4)
  if (name === 'doze') weight *= clamp((idleSeconds - 12) / 30, 0.05, 3) * (quiet ? 2 : 1)
  if (name === 'still' && quiet) weight *= 4
  return weight
}

/** 次の動きのくじ引き。決まった順の繰り返しに見せないため、毎回引く。 */
export function chooseMove(situation: MoveSituation, random: () => number): MoveName {
  const entries = Object.entries(LIKELIHOOD[situation.place]) as [MoveName, number][]
  const weights = entries.map(([name, base]) => weightOf(name, base, situation))
  let left = random() * weights.reduce((sum, weight) => sum + weight, 0)
  for (const [index, weight] of weights.entries()) {
    left -= weight
    if (left <= 0 && weight > 0) return entries[index][0]
  }
  return 'look'
}
