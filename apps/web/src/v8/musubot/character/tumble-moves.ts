import type { ActorBody } from './actor-body'
import { dodge } from './calm-moves'
import type { Move } from './move-choice'
import { walkHome } from './walk-moves'

/** 手足をしまい、行く向きと反対へ体を傾けて、はずみをつける。 */
function* tuckIn(actor: ActorBody, direction: number): Move {
  actor.set({ yaw: actor.frontYaw, lookX: direction, crouch: 0.3, scaleY: 0.94, scaleX: 1.05 })
  yield 0.22
  actor.set({
    tuck: 1,
    crouch: 0,
    scaleY: 0.9,
    scaleX: 1.08,
    eyeLeft: 0,
    eyeRight: 0,
    smile: 0.8,
    lookX: 0,
  })
  actor.kick('y', 130)
  yield 0.26
  actor.set({ scaleY: 1, scaleX: 1, eyeLeft: 1, eyeRight: 1 })
  yield 0.12
  actor.windUp = -direction
  yield 0.3
  actor.windUp = 0
}

function* rollAlong(actor: ActorBody, sides: number, x: number, z: number): Move {
  actor.set({ happy: 1, smile: 1, open: 0.35 })
  actor.rollTo(sides, x, z)
  while (actor.rolling) yield 0.03
  actor.set({ happy: 0, open: 0 })
}

/** 手足を出して立つ。 */
function* untuck(actor: ActorBody, dizzy: boolean): Move {
  if (actor.isTipped) {
    actor.kick('y', 420)
    actor.turnUpright()
    yield 0.2
    actor.set({ armLeft: 80, armRight: 80 })
  }
  actor.set({ tuck: 0, scaleY: 1.08, scaleX: 0.95, wide: 0.6 })
  actor.kick('y', 160)
  yield 0.3
  actor.set({ scaleY: 1, scaleX: 1, armLeft: 14, armRight: 14, wide: 0 })
  if (dizzy) {
    actor.set({
      dizzy: 1,
      smile: -0.2,
      mouthWidth: 0.7,
      armLeft: 34,
      armRight: 34,
      reachLeft: 0.7,
      reachRight: 0.7,
    })
    for (let step = 0; step < 4; step++) {
      const odd = step % 2 === 1
      actor.set({ tilt: odd ? 7 : -7 })
      yield 0.3
    }
    actor.set({ dizzy: 0, tilt: 0, smile: 0.8, mouthWidth: 1 })
    actor.kick('y', 120)
    yield 0.5
  } else yield 0.25
}

/** その場から転がって行き、転がるか歩くかして戻る。 */
export function* koro(actor: ActorBody): Move {
  const [leftEnd, rightEnd] = actor.room
  const rightSpace = rightEnd - actor.x
  const leftSpace = actor.x - leftEnd
  const goRight = actor.random() < rightSpace / Math.max(1, rightSpace + leftSpace)
  const direction = goRight ? 1 : -1
  const space = goRight ? rightSpace : leftSpace
  let sides = 1
  while (sides < 4 && Math.abs(actor.rollSpan(direction * (sides + 1))) * 0.85 < space) sides++
  if (sides > 1 && actor.random() < 0.35) sides--
  const startX = actor.x
  const distance = Math.min(Math.abs(actor.rollSpan(direction * sides)), space) * direction

  yield* tuckIn(actor, direction)
  yield* rollAlong(actor, direction * sides, startX + distance, actor.z + actor.between(0, 0.1))
  if (actor.random() < 0.5) {
    actor.set({ lookX: -1 })
    yield actor.between(0.4, 0.9)
    actor.set({ lookX: 1 })
    yield actor.between(0.2, 0.6)
  } else {
    actor.set({ wide: 1 })
    yield actor.between(0.4, 0.8)
    actor.set({ wide: 0 })
  }
  if (actor.random() < 0.7) {
    yield* rollAlong(actor, -direction * sides, startX, actor.homeZ)
    yield* untuck(actor, sides > 1 || actor.random() < 0.3)
  } else {
    yield* untuck(actor, true)
    yield* walkHome(actor, 1)
    yield 0.3
  }
}

/** 外から丸窓の中へ、転がって帰る。 */
export function* rollin(actor: ActorBody): Move {
  const sides = Math.max(1, Math.round(Math.abs(actor.x) / 215))
  yield* tuckIn(actor, 1)
  yield* rollAlong(actor, sides, -8, 0.06)
  yield* untuck(actor, false)
  yield* walkHome(actor, 1.15)
  yield 0.2
}

/** その角度まで倒れる。 */
function* fallTo(actor: ActorBody, angle: number, seconds = 0.42): Move {
  actor.turnTo(angle)
  actor.set({ lie: 1 })
  yield seconds
}

function* getUp(actor: ActorBody): Move {
  actor.kick('y', 330)
  actor.turnUpright()
  actor.set({
    lie: 0,
    footLeftX: 0,
    footLeftY: 0,
    footRightX: 0,
    footRightY: 0,
    armLeft: 70,
    armRight: 70,
    dizzy: 0,
  })
  yield 0.45
  actor.set({ armLeft: 14, armRight: 14, scaleY: 0.93, scaleX: 1.05 })
  yield 0.12
  actor.set({ scaleY: 1, scaleX: 1 })
}

/** あおむけで足をばたつかせる。 */
function* kickLegs(actor: ActorBody, times: number, pause: number): Move {
  for (let step = 0; step < times; step++) {
    const odd = step % 2 === 1
    actor.set({
      footLeftX: odd ? 26 : -16,
      footRightX: odd ? -16 : 26,
      footLeftY: odd ? 16 : 0,
      footRightY: odd ? 0 : 16,
      armLeft: odd ? 120 : 80,
      armRight: odd ? 80 : 120,
    })
    yield pause
  }
}

/** 腹をかかえて笑い、ときどき笑い転げる。 */
export function* laugh(actor: ActorBody): Move {
  actor.set({ happy: 1, open: 0.7, smile: 1, mouthWidth: 1.2 })
  yield 0.35
  actor.set({
    open: 1.15,
    mouthWidth: 1.35,
    armLeft: -46,
    reachLeft: 0.72,
    armRight: -46,
    reachRight: 0.72,
  })
  const times = 4 + Math.floor(actor.random() * 3)
  for (let step = 0; step < times; step++) {
    const odd = step % 2 === 1
    actor.set({ tilt: odd ? -10 : -5, crouch: odd ? 0.22 : 0.06, scaleY: odd ? 0.95 : 1.02 })
    yield 0.14
  }
  if (actor.random() < 0.6) {
    const side = actor.pickSide()
    actor.set({ tilt: 0, scaleY: 1 })
    yield* fallTo(actor, 180 * side)
    for (const rock of [14, -14]) {
      yield* kickLegs(actor, 5, 0.12)
      actor.turnTo(actor.bodyAngle + rock * side)
    }
    yield* kickLegs(actor, 3, 0.16)
    actor.set({ happy: 0, open: 0 })
    yield 0.3
    yield* getUp(actor)
  }
  actor.set({ happy: 0, open: 0, smile: 0.8 })
  yield 0.5
}

/** 走ってつまずき、ひっくり返って、なかったことにする。 */
export function* zukko(actor: ActorBody): Move {
  const [leftEnd, rightEnd] = actor.room
  const side = actor.homeX - leftEnd > rightEnd - actor.homeX ? -1 : 1
  const run = Math.min(150, Math.abs((side > 0 ? rightEnd : leftEnd) - actor.x) * 0.7)
  actor.set({ smile: 1, open: 0.3 })
  actor.walkTo(actor.x + side * run, actor.homeZ + 0.05, 1.7)
  yield* actor.arrive(0.03)
  actor.set({
    yaw: actor.frontYaw,
    wide: 1,
    bang: 1,
    open: 0.6,
    mouthWidth: 0.7,
    armLeft: 130,
    armRight: 130,
    tilt: 0,
  })
  actor.kick('y', 300)
  actor.slide(side * 230)
  yield* fallTo(actor, actor.bodyAngle + 118 * side, 0.4)
  actor.set({ scaleY: 0.84, scaleX: 1.12, wide: 0, bang: 0 })
  actor.kick('y', 90)
  yield 0.12
  actor.turnTo(actor.bodyAngle + 62 * side)
  actor.set({ scaleY: 1, scaleX: 1, eyeLeft: 0, eyeRight: 0, open: 0, smile: -0.4 })
  yield 0.35
  yield* kickLegs(actor, 6, 0.13)
  actor.set({
    eyeLeft: 1,
    eyeRight: 1,
    lookX: -1,
    footLeftX: 0,
    footRightX: 0,
    footLeftY: 0,
    footRightY: 0,
  })
  yield 0.45
  actor.set({ lookX: 1 })
  yield 0.4
  yield* getUp(actor)
  yield 0.15
  yield* dodge(actor)
  actor.relax()
  yield* walkHome(actor, 1)
  yield 0.2
}
