/** 今の姿勢。左右は見る人から見た向き。角度は度。 */
export interface Pose {
  /** 跳び上がった高さ。 */
  y: number
  tilt: number
  scaleX: number
  scaleY: number
  /** 体の向き。0が正面、90で右向き。 */
  yaw: number
  lookX: number
  lookY: number
  /** 目の開き。0が閉じ、1がふだん。 */
  eyeLeft: number
  eyeRight: number
  /** 1で、笑って閉じた目。 */
  happy: number
  /** 1で、見開いた目。 */
  wide: number
  /** まぶたの傾き。マイナスは困り顔、プラスは怒り顔。 */
  brow: number
  smile: number
  open: number
  mouthWidth: number
  armLeft: number
  reachLeft: number
  armRight: number
  reachRight: number
  /** ひじの曲がる向き（1か-1）。 */
  bendLeft: number
  bendRight: number
  footLeftX: number
  footLeftY: number
  footRightX: number
  footRightY: number
  crouch: number
  sweat: number
  zzz: number
  think: number
  spark: number
  note: number
  bang: number
  /** 印を動かすための経過秒。 */
  time: number
  /** 線の描き直しの番号。変わるたびに線が少しゆらぐ。 */
  boil: number
  /** 手足をしまう量。1で全部しまう。 */
  tuck: number
  /** 転がった角度。 */
  roll: number
  /** 1で、目が回っている。 */
  dizzy: number
  /** 転がる勢い。符号は進む向き。 */
  dust: number
  /** ひっくり返る量。 */
  lie: number
  /** 1で、歯を見せて笑う。 */
  grin: number
  /** 口の片方を上げる量。 */
  skew: number
}

/** 何もしていない時の姿勢。ばねの計算はこの並びの順に進む（着地の反動が同じコマで効くように y を先に置く）。 */
export const DEFAULT_POSE: Readonly<Pose> = {
  y: 0,
  tilt: 0,
  scaleX: 1,
  scaleY: 1,
  yaw: 0,
  lookX: 0,
  lookY: 0,
  eyeLeft: 1,
  eyeRight: 1,
  happy: 0,
  wide: 0,
  brow: 0,
  smile: 0.5,
  open: 0,
  mouthWidth: 1,
  armLeft: 14,
  reachLeft: 0.95,
  armRight: 14,
  reachRight: 0.95,
  bendLeft: 1,
  bendRight: 1,
  footLeftX: 0,
  footLeftY: 0,
  footRightX: 0,
  footRightY: 0,
  crouch: 0,
  sweat: 0,
  zzz: 0,
  think: 0,
  spark: 0,
  note: 0,
  bang: 0,
  time: 0,
  boil: 0,
  tuck: 0,
  roll: 0,
  dizzy: 0,
  dust: 0,
  lie: 0,
  grin: 0,
  skew: 0,
}

export const POSE_KEYS = Object.keys(DEFAULT_POSE) as (keyof Pose)[]
