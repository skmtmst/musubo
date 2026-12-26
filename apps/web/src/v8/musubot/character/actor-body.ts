import { clamp, wrapAngle } from './geometry'
import type { Move, MoveName } from './move-choice'
import { DEFAULT_POSE, POSE_KEYS, type Pose } from './pose'
import { rollTable, type RollTable } from './rolling'

/** ばねの強さ。ここに無い物は DEFAULT_STIFFNESS。 */
const STIFFNESS: Partial<Pose> = {
  eyeLeft: 900,
  eyeRight: 900,
  lookX: 220,
  lookY: 220,
  yaw: 70,
  tilt: 130,
  scaleX: 260,
  scaleY: 260,
  crouch: 160,
  open: 260,
  smile: 200,
  brow: 200,
  armLeft: 95,
  armRight: 95,
  reachLeft: 120,
  reachRight: 120,
  tuck: 210,
  lie: 170,
  skew: 200,
  mouthWidth: 200,
}
const DEFAULT_STIFFNESS = 140

/** 揺れのおさまりやすさ。1で揺れ戻しなし。 */
const DAMPING: Partial<Pose> = {
  scaleX: 0.42,
  scaleY: 0.42,
  tilt: 0.55,
  armLeft: 0.55,
  armRight: 0.55,
  eyeLeft: 1,
  eyeRight: 1,
  yaw: 0.85,
  tuck: 0.9,
}
const DEFAULT_DAMPING = 0.72

/** 途中の値に意味がないので、ばねを通さずすぐ切り替える。 */
const INSTANT = new Set<keyof Pose>([
  'time',
  'boil',
  'happy',
  'bendLeft',
  'bendRight',
  'roll',
  'dizzy',
  'dust',
  'grin',
])

const GRAVITY = 1500
/** 奥行き1を、横の長さに置きかえた値。 */
const DEPTH_LENGTH = 520
/** 指やカーソルを追い続ける秒数。 */
const GAZE_SECONDS = 2.6
const TURN_SECONDS = 0.42
const FULL_TURN = 360

interface Walk {
  x: number
  z: number
  pace: number
}

interface Turn {
  from: number
  to: number
  progress: number
}

interface Roll {
  table: RollTable
  direction: number
  speed: number
  /** 最後に乗りこえる角の角度。ここから先は、面に落ちて揺れながら止まる。 */
  lastPeak: number
  endAngle: number
  startX: number
  startZ: number
  endX: number
  endZ: number
  startDistance: number
  endDistance: number
  seconds: number
}

/** 体の動き。言われた姿勢や場所へ、ばねと重さで近づいていく。何をするかは決めない。 */
export class ActorBody {
  x = 0
  z = 0
  homeX = 0
  homeZ = 0
  /** 転がってよい横の幅 [左端, 右端]。 */
  room: readonly [number, number] = [0, 0]
  /** 元気さ。小さいほど、ゆっくり静かに動く。 */
  lively = 1
  /** 転がり始める前の、体の傾け（-1〜1）。 */
  windUp = 0
  asleep = false
  moveName: MoveName = 'still'
  /** 居眠りから覚めてからの秒数。長いほど眠くなる。 */
  idleSeconds = 0
  target: Pose = { ...DEFAULT_POSE }
  pose: Pose = { ...DEFAULT_POSE }
  walk: Walk | null = null
  rolling: Roll | null = null

  protected time: number
  protected readonly current: Pose = { ...DEFAULT_POSE }
  private readonly speed: Partial<Pose> = {}
  private angle = 0
  private turn: Turn | null = null
  private slideSpeed = 0
  private windUpAngle = 0
  private dust = 0
  private stride = 0
  private breath: number
  private boil = 0
  private boilIn = 0
  private blinkIn = 1
  private glanceIn = 1
  private glance: readonly [number, number] | null = null
  private gaze: readonly [number, number] = [0, 0]
  private gazeUntil = -1

  constructor(readonly random: () => number) {
    this.time = this.between(0, 20)
    this.breath = this.between(0, 6)
  }

  between(low: number, high: number) {
    return low + (high - low) * this.random()
  }

  pickSide() {
    return this.random() < 0.5 ? -1 : 1
  }

  set(change: Partial<Pose>) {
    Object.assign(this.target, change)
  }

  /** はずみをつける。 */
  kick(key: keyof Pose, speed: number) {
    this.speed[key] = (this.speed[key] ?? 0) + speed
  }

  /** 何回転していても、いちばん近い正面。逆回りにほどけないため。 */
  get frontYaw() {
    return Math.round(this.target.yaw / FULL_TURN) * FULL_TURN
  }

  get bodyAngle() {
    return this.angle
  }

  get isTipped() {
    return this.angle % FULL_TURN !== 0
  }

  /** ふだんの姿勢へ戻る。 */
  relax() {
    const yaw = this.frontYaw
    this.target = { ...DEFAULT_POSE, yaw }
    this.asleep = false
    this.walk = null
  }

  /** 転がる途中で別の動きに変わる時は、まず起き上がる。 */
  protected standUp() {
    this.rolling = null
    this.slideSpeed = 0
    this.windUp = 0
    if (this.isTipped) this.turnUpright()
    else this.angle = 0
  }

  turnTo(angle: number) {
    this.turn = { from: this.angle, to: angle, progress: 0 }
  }

  turnUpright() {
    this.turnTo(Math.round(this.angle / FULL_TURN) * FULL_TURN)
  }

  walkTo(x: number, z: number, pace: number) {
    this.walk = { x, z, pace }
  }

  /** 歩き終わるまで待つ。checkEvery は確かめる間隔（秒）。 */
  *arrive(checkEvery: number): Move {
    while (this.walk) yield checkEvery
  }

  slide(speed: number) {
    this.slideSpeed = speed
  }

  lookToward(x: number, y: number) {
    this.gaze = [clamp(x, -1.2, 1.2), clamp(y, -1.1, 1.1)]
    this.gazeUntil = this.time + GAZE_SECONDS
  }

  /** 面を sides 枚ぶん転がりながら、その場所まで進む。符号は向き。 */
  rollTo(sides: number, x: number, z: number) {
    const table = rollTable()
    const { restAngles } = table
    const count = restAngles.length
    const direction = Math.sign(sides) || 1
    const wrapped = ((this.angle % FULL_TURN) + FULL_TURN) % FULL_TURN
    const base = this.angle - wrapped
    let side = 0
    let nearest = Infinity
    restAngles.forEach((angle, index) => {
      for (const round of [0, 1]) {
        const distance = Math.abs(angle + round * FULL_TURN - wrapped)
        if (distance >= nearest) continue
        nearest = distance
        side = index + round * count
      }
    })
    const restAt = (index: number) =>
      base + Math.floor(index / count) * FULL_TURN + restAngles[((index % count) + count) % count]
    const endAngle = restAt(side + sides)
    const previous = restAt(side + sides - direction)
    let lastPeak = previous
    let peakHeight = 0
    for (
      let angle = previous;
      direction > 0 ? angle <= endAngle : angle >= endAngle;
      angle += direction
    ) {
      const height = table.heightAt(angle)
      if (height <= peakHeight) continue
      peakHeight = height
      lastPeak = angle
    }
    this.rolling = {
      table,
      direction,
      speed: 0,
      lastPeak,
      endAngle,
      startX: this.x,
      startZ: this.z,
      endX: x,
      endZ: z,
      startDistance: table.distanceAt(this.angle),
      endDistance: table.distanceAt(endAngle),
      seconds: 0,
    }
  }

  /** 面を sides 枚ぶん転がった時に進む距離。 */
  rollSpan(sides: number) {
    const { restAngles, roundDistance, distanceAt } = rollTable()
    const count = restAngles.length
    const side = ((sides % count) + count) % count
    return Math.floor(sides / count) * roundDistance + distanceAt(restAngles[side])
  }

  protected advanceClock(seconds: number) {
    this.time += seconds
    this.boilIn -= seconds
    if (this.boilIn >= 0) return
    this.boilIn = 0.24
    this.boil = (this.boil + 1 + Math.floor(this.random() * 2)) % 4
  }

  /** resting は、自分から始めた動きが何もない時。 */
  protected advanceBody(seconds: number, resting: boolean) {
    const gait = this.advanceWalk(seconds)
    this.advanceRoll(seconds)
    this.advanceSlide(seconds)
    this.windUpAngle += (this.windUp * 13 - this.windUpAngle) * Math.min(1, seconds * 11)
    const eyesOpen = this.advanceBlink(seconds)
    const [lookX, lookY] = this.advanceGaze(seconds, resting)
    this.advanceSprings(seconds, {
      ...this.target,
      lookX,
      lookY,
      tilt: this.target.tilt + gait.sway,
      armLeft: this.target.armLeft + gait.armSwing * 0.8,
      armRight: this.target.armRight - gait.armSwing * 0.8,
    })
    this.breath += seconds * (1.7 + 0.5 * Math.sin(this.time * 0.13)) * (this.asleep ? 0.6 : 1)
    this.pose = this.composePose(gait, eyesOpen)
  }

  private advanceWalk(seconds: number) {
    const gait = { leftX: 0, leftY: 0, rightX: 0, rightY: 0, bob: 0, sway: 0, armSwing: 0 }
    const { walk, target } = this
    if (!walk) return gait
    const dx = walk.x - this.x
    const dz = (walk.z - this.z) * DEPTH_LENGTH
    const distance = Math.hypot(dx, dz)
    if (distance < 5) {
      this.x = walk.x
      this.z = walk.z
      this.walk = null
      return gait
    }
    const energy = Math.max(0.7, this.lively)
    const heading = (Math.atan2(dx, -dz) * 180) / Math.PI
    target.yaw += wrapAngle(heading - target.yaw)
    // 体がまだ進む向きを向いていない間は遅くして、横すべりに見せない。
    const facing = Math.max(0.12, Math.cos(((this.current.yaw - target.yaw) * Math.PI) / 180))
    const advance = Math.min(distance, 150 * walk.pace * energy * seconds * facing)
    this.x += (dx / distance) * advance
    this.z += ((dz / distance) * advance) / DEPTH_LENGTH
    this.stride += seconds * 10.5 * walk.pace * energy

    const swing = Math.cos(this.stride)
    const lift = Math.sin(this.stride)
    const front = Math.cos((this.current.yaw * Math.PI) / 180)
    const side = Math.sin((this.current.yaw * Math.PI) / 180)
    gait.leftX = swing * 20 * side
    gait.leftY = Math.max(0, lift) * 15 - swing * 6 * front
    gait.rightX = -swing * 20 * side
    gait.rightY = Math.max(0, -lift) * 15 + swing * 6 * front
    gait.bob = Math.abs(lift) * 6
    gait.sway = lift * 5 * Math.abs(front)
    gait.armSwing = swing * 24
    return gait
  }

  private advanceRoll(seconds: number) {
    this.dust = 0
    if (this.turn) this.advanceTurn(this.turn, seconds)
    else if (this.rolling) this.advanceRolling(this.rolling, seconds)
  }

  private advanceTurn(turn: Turn, seconds: number) {
    turn.progress += seconds / TURN_SECONDS
    const progress = Math.min(1, turn.progress)
    const eased = progress * progress * (3 - 2 * progress)
    this.angle = turn.from + (turn.to - turn.from) * eased
    if (progress < 1) return
    this.angle = turn.to % FULL_TURN === 0 ? 0 : turn.to
    this.turn = null
  }

  /** 角で持ち上がるとゆっくり、面へ落ちると速い。進む距離は角度に合わせ、床の上をすべらせない。 */
  private advanceRolling(roll: Roll, seconds: number) {
    const { table, direction } = roll
    const energy = clamp(this.lively, 0.7, 1.35)
    const pastPeak = direction > 0 ? this.angle >= roll.lastPeak : this.angle <= roll.lastPeak
    roll.seconds += seconds
    const slice = seconds / 4
    for (let step = 0; step < 4; step++) {
      if (pastPeak) {
        const slope = table.heightAt(this.angle + 1) - table.heightAt(this.angle - 1)
        roll.speed += ((-27 * slope * 28.6) / 90 - roll.speed * 4.6) * slice
      } else {
        const fall = Math.max(0, table.maxHeight - table.heightAt(this.angle))
        const start = Math.min(1, 0.35 + roll.seconds * 2.4)
        roll.speed = direction * (1.7 + Math.sqrt(fall * 0.62)) * start * energy
      }
      this.angle += roll.speed * slice * 57.3
    }
    const progress =
      (table.distanceAt(this.angle) - roll.startDistance) / (roll.endDistance - roll.startDistance)
    this.x = roll.startX + (roll.endX - roll.startX) * progress
    this.z = roll.startZ + (roll.endZ - roll.startZ) * clamp(progress, 0, 1)
    this.dust = clamp(roll.speed / 6, -1, 1)

    const remaining = roll.endAngle - this.angle
    // はみ出した目が床に当たる面でも、決めた角度に落ち着かせる。
    if (pastPeak && Math.abs(remaining) < 26) {
      roll.speed += (remaining * 0.32 * seconds * 57.3) / 9
    }
    const settled = pastPeak && Math.abs(remaining) < 2 && Math.abs(roll.speed) < 0.25
    if (!settled && roll.seconds <= 6) return
    this.angle = roll.endAngle % FULL_TURN === 0 ? 0 : roll.endAngle
    this.x = roll.endX
    this.z = roll.endZ
    this.rolling = null
  }

  /** 転んだあとの、床をすべる勢い。 */
  private advanceSlide(seconds: number) {
    if (!this.slideSpeed) return
    this.x += this.slideSpeed * seconds
    this.slideSpeed *= Math.exp(-3.4 * seconds)
    this.dust = clamp(this.slideSpeed / 160, -1, 1)
    if (Math.abs(this.slideSpeed) < 8) this.slideSpeed = 0
  }

  /** まばたき。間隔はばらばらで、たまに2回続ける。 */
  private advanceBlink(seconds: number) {
    this.blinkIn -= seconds
    if (this.blinkIn >= 0) return true
    const closedFor = -this.blinkIn
    if (closedFor > 0.11) this.blinkIn = this.random() < 0.18 ? 0.1 : this.between(1.4, 6.2)
    return closedFor >= 0.07
  }

  /** 近くで動く指やカーソルを追い、いなければ気ままに見る。 */
  private advanceGaze(seconds: number, resting: boolean): readonly [number, number] {
    const { target } = this
    if (this.time < this.gazeUntil && !this.asleep && !this.walk) return this.gaze
    if (!resting) return [target.lookX, target.lookY]
    this.glanceIn -= seconds
    if (this.glanceIn < 0) {
      this.glanceIn = this.between(0.7, 3.2)
      this.glance =
        this.random() < 0.4 ? [0, 0] : [this.between(-0.7, 0.7), this.between(-0.5, 0.5)]
    }
    return this.glance ?? [target.lookX, target.lookY]
  }

  private advanceSprings(seconds: number, goal: Pose) {
    const { current, speed } = this
    for (const key of POSE_KEYS) {
      if (INSTANT.has(key)) {
        current[key] = goal[key]
        continue
      }
      if (key === 'y') {
        this.advanceJump(seconds)
        continue
      }
      const stiffness = STIFFNESS[key] ?? DEFAULT_STIFFNESS
      const friction = 2 * Math.sqrt(stiffness) * (DAMPING[key] ?? DEFAULT_DAMPING)
      const before = speed[key] ?? 0
      const after = before + (stiffness * (goal[key] - current[key]) - friction * before) * seconds
      speed[key] = after
      current[key] += after * seconds
    }
  }

  private advanceJump(seconds: number) {
    const { current, speed } = this
    const falling = (speed.y ?? 0) - GRAVITY * seconds
    current.y += falling * seconds
    speed.y = falling
    if (current.y > 0) return
    if (falling < -140) {
      this.kick('scaleY', -1.6)
      this.kick('scaleX', 1.4)
    }
    current.y = 0
    speed.y = 0
  }

  private composePose(gait: ReturnType<ActorBody['advanceWalk']>, eyesOpen: boolean): Pose {
    const { current, time } = this
    const breath = Math.sin(this.breath) * (this.asleep ? 0.022 : 0.011)
    const drift = Math.sin(time * 0.7 + 1) * 0.6 + Math.sin(time * 1.31) * 0.4
    const tuck = clamp(current.tuck, 0, 1)
    const lie = clamp(current.lie, 0, 1)
    const eyeLimit = eyesOpen ? 1.1 : 0
    return {
      ...current,
      tuck,
      lie,
      time,
      boil: this.boil,
      dust: this.dust,
      roll: this.angle + (this.rolling ? 0 : this.windUpAngle),
      y: Math.max(0, current.y) + gait.bob,
      tilt: (current.tilt + drift * 1.1) * (1 - Math.max(tuck, lie)),
      scaleY: clamp(current.scaleY + breath, 0.6, 1.3),
      scaleX: clamp(current.scaleX - breath * 0.6, 0.7, 1.35),
      eyeLeft: clamp(current.eyeLeft, 0, eyeLimit),
      eyeRight: clamp(current.eyeRight, 0, eyeLimit),
      wide: clamp(current.wide, 0, 1.2),
      open: Math.max(0, current.open),
      crouch: clamp(current.crouch, -0.1, 0.85),
      reachLeft: clamp(current.reachLeft, 0.2, 1),
      reachRight: clamp(current.reachRight, 0.2, 1),
      footLeftX: current.footLeftX + gait.leftX,
      footLeftY: current.footLeftY + gait.leftY,
      footRightX: current.footRightX + gait.rightX,
      footRightY: current.footRightY + gait.rightY,
    }
  }
}
