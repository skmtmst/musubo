import type { ActorBody } from './actor-body'
import { proud, wave } from './calm-moves'
import type { Move } from './move-choice'
import { DOOR } from './scene'

/** 居場所へ歩いて戻り、正面を向く。 */
export function* walkHome(actor: ActorBody, pace: number): Move {
  actor.walkTo(actor.homeX, actor.homeZ, pace)
  yield* actor.arrive(0.05)
  actor.set({ yaw: 0 })
}

/** 今の場所から、新しい居場所まで歩く。 */
export function* travel(actor: ActorBody): Move {
  actor.set({ lookX: 0.3 })
  yield 0.1
  actor.walkTo(actor.homeX * 0.35, (actor.z + actor.homeZ) / 2, 1.15)
  yield* actor.arrive(0.05)
  yield* walkHome(actor, 1.15)
  yield 0.2
}

/** のれんをくぐって、奥から歩いて出てくる。 */
export function* come(actor: ActorBody): Move {
  actor.moveName = 'come'
  actor.relax()
  actor.walkTo(DOOR.x, DOOR.z + 0.3, 1.2)
  yield* actor.arrive(0.05)
  actor.walkTo(DOOR.x, DOOR.z - 0.3, 1)
  yield* actor.arrive(0.05)
  const bend = actor.between(-60, 60)
  actor.walkTo((DOOR.x + actor.homeX) / 2 + bend, (DOOR.z + actor.homeZ) / 2, 1.1)
  yield* actor.arrive(0.05)
  yield* walkHome(actor, 1.1)
  yield 0.25
  if (actor.random() < 0.6) yield* wave(actor)
}

/** 見つかってあわてて走り、行きすぎて急ブレーキで戻る。 */
export function* awate(actor: ActorBody): Move {
  actor.set({ wide: 1, bang: 1, armLeft: 90, armRight: 90 })
  actor.kick('y', 220)
  yield 0.4
  actor.set({ bang: 0, open: 0.4 })
  actor.walkTo(DOOR.x, DOOR.z - 0.3, 2.1)
  yield* actor.arrive(0.03)
  const overrun = Math.min(110, actor.room[1] - actor.homeX)
  actor.walkTo(actor.homeX + overrun, actor.homeZ, 2.2)
  yield* actor.arrive(0.03)
  actor.set({
    yaw: actor.frontYaw + 50,
    tilt: -17,
    armLeft: 110,
    armRight: 110,
    wide: 0,
    open: 0.7,
  })
  actor.slide(90)
  yield 0.45
  actor.set({ tilt: 0 })
  actor.walkTo(actor.homeX, actor.homeZ, 1.4)
  yield* actor.arrive(0.04)
  actor.set({ yaw: 0, open: 0, sweat: 1, armLeft: 14, armRight: 14 })
  yield 0.25
  actor.set({ sweat: 0 })
  yield* proud(actor)
}

/** のれんのわきから、ちらっと見て引っこむ。 */
export function* nozoki(actor: ActorBody): Move {
  if (actor.z < DOOR.z) {
    actor.walkTo(DOOR.x, DOOR.z - 0.12, 1.9)
    yield* actor.arrive(0.05)
  }
  actor.walkTo(DOOR.x, DOOR.z + 0.42, 1.8)
  yield* actor.arrive(0.05)
  const times = 2 + Math.floor(actor.random() * 2)
  let side = actor.pickSide()
  for (let step = 0; step < times; step++) {
    actor.walkTo(DOOR.x + side * 62, DOOR.z + 0.13, 2)
    yield* actor.arrive(0.04)
    actor.set({ yaw: side * 10, tilt: side * 13, lookX: side, crouch: 0.1, wide: 0.5 })
    yield actor.between(0.5, 1)
    actor.set({ lookX: -side * 0.6 })
    yield 0.35
    actor.set({ wide: 1, bang: 1 })
    yield 0.22
    actor.set({ wide: 0, bang: 0, tilt: 0 })
    actor.walkTo(DOOR.x - side * 20, DOOR.z + 0.5, 2)
    yield* actor.arrive(0.04)
    yield actor.between(0.2, 0.7)
    side = -side
  }
  if (actor.random() < 0.5) {
    actor.moveName = 'awate'
    yield* awate(actor)
  } else yield* come(actor)
}
