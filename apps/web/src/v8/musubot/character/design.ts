/** [横, 縦]。縦は足元が0で、上がマイナス。 */
export type Point = readonly [number, number]

export const INK = '#0c0f0e'
export const PAPER = '#ffffff'
export const NORI_GREEN = '#2f9e62'
export const MOUTH_RED = '#e5533f'
export const STAR_GOLD = '#f2b53a'
export const SWEAT_BLUE = '#8fd0f0'

/** おにぎりの右半分の輪郭（上から下）。左は同じ形を裏返して使う。 */
export const BODY_PROFILE: readonly Point[] = [
  [0, -186],
  [30, -178],
  [56, -146],
  [80, -102],
  [101, -58],
  [106, -26],
  [88, -4],
  [46, 3],
  [0, 5],
]

export const BODY = {
  /** てっぺんを片側へずらす量。左右対称だと手描きに見えないため。 */
  lean: -7,
  outline: 5,
  /** 回る時の中心の高さ。 */
  centerY: -72,
  wobbleSeed: 97,
}

/** 太さは [付け根, 先]。 */
export const LIMBS = {
  armWidth: [17, 13] as Point,
  legWidth: [15, 8.5] as Point,
  armLength: 66,
  legLength: 62,
  footLength: 21,
}

export interface EyeDesign {
  /** 顔の正面から見た横の角度（度）。 */
  angle: number
  y: number
  radiusX: number
  radiusY: number
  /** ふだんのまぶたの下がり具合。0が全開。 */
  lid: number
  pupil: number
  /** 体の外へはみ出させる量。 */
  push: number
}

/** 目は [向かって左, 向かって右]。大きさをそろえないのが、このキャラの顔つき。 */
export const EYES: readonly [EyeDesign, EyeDesign] = [
  { angle: -55, y: -119, radiusX: 27, radiusY: 26, lid: 0.2, pupil: 7.6, push: -8 },
  { angle: 55, y: -114, radiusX: 23.5, radiusY: 23, lid: 0.2, pupil: 7.2, push: 9 },
]

/** 目の開きがこれより小さい時は、閉じた目の線に替える。 */
export const EYE_SHUT_BELOW = 0.34

export const MOUTH = { y: -86, halfWidth: 9 * 1.9 }

export interface ToothDesign {
  x: number
  width: number
  height: number
}

/** 口を大きく開けた時だけ見える前歯。 */
export const TEETH: readonly ToothDesign[] = [
  { x: -5, width: 10, height: 11 },
  { x: 6, width: 9, height: 10 },
]
/** 口の開きがこれを超えたら前歯を見せる。 */
export const TEETH_SHOW_ABOVE = 14

/** 米つぶの線。[横の角度, 高さ, 線の傾き]。顔の上には描かない。 */
export const RICE_TICKS: readonly (readonly [number, number, number])[] = [
  [-20, -160, 30],
  [14, -150, -40],
  [100, -120, 30],
  [140, -90, -20],
  [175, -130, 50],
  [-160, -70, 0],
  [-120, -110, 40],
  [170, -40, 20],
  [-140, -30, -40],
  [130, -40, 60],
]
