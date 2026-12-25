import type { ActorBody } from './actor-body'
import type { Move } from './move-choice'

export function* still(actor: ActorBody): Move {
  yield actor.between(1.5, 5)
}

export function* look(actor: ActorBody): Move {
  const times = 2 + Math.floor(actor.random() * 3)
  let side = actor.pickSide()
  for (let step = 0; step < times; step++) {
    actor.set({
      lookX: side * actor.between(0.6, 1.1),
      lookY: actor.between(-0.8, 0.5),
      yaw: side * actor.between(6, 34),
      tilt: side * actor.between(-2, 4),
    })
    yield actor.between(0.35, 1.5)
    side = actor.random() < 0.75 ? -side : side
  }
}

export function* yawn(actor: ActorBody): Move {
  actor.set({ eyeLeft: 0.5, eyeRight: 0.5, smile: 0 })
  yield 0.5
  actor.set({
    open: 1.15,
    mouthWidth: 1.15,
    eyeLeft: 0,
    eyeRight: 0,
    scaleY: 1.07,
    scaleX: 0.96,
    tilt: -4,
    armRight: -70,
    reachRight: 0.8,
    bendRight: -1,
  })
  yield actor.between(1, 1.9)
  actor.set({
    open: 0,
    scaleY: 0.97,
    scaleX: 1.03,
    tilt: 0,
    armRight: 14,
    reachRight: 0.95,
    bendRight: 1,
    eyeLeft: 0.35,
    eyeRight: 0.35,
  })
  yield actor.between(0.5, 1.1)
  if (actor.random() < 0.4) {
    actor.set({ eyeLeft: 0, eyeRight: 0 })
    yield 0.5
  }
}

/** うとうとして、はっと起きる。 */
export function* doze(actor: ActorBody): Move {
  actor.asleep = true
  const times = 1 + Math.floor(actor.random() * 3)
  for (let step = 0; step < times; step++) {
    actor.set({ eyeLeft: 0.3, eyeRight: 0.3, tilt: 3, smile: 0.1 })
    yield actor.between(0.5, 1.1)
    actor.set({
      eyeLeft: 0,
      eyeRight: 0,
      tilt: actor.pickSide() * actor.between(7, 13),
      scaleY: 0.96,
      scaleX: 1.03,
      zzz: 1,
      armLeft: 6,
      armRight: 6,
      lookY: 0.5,
    })
    yield actor.between(1.8, 4.5)
  }
  actor.asleep = false
  actor.set({
    zzz: 0,
    eyeLeft: 1,
    eyeRight: 1,
    wide: 1,
    tilt: 0,
    scaleY: 1.05,
    scaleX: 0.97,
    bang: 1,
    lookY: 0,
  })
  actor.kick('y', 150)
  yield 0.55
  actor.set({ wide: 0, bang: 0, lookX: 1 })
  yield 0.4
  actor.set({ lookX: -1 })
  yield 0.4
  actor.idleSeconds = 0
}

export function* stretch(actor: ActorBody): Move {
  actor.set({ crouch: 0.3, scaleY: 0.93, scaleX: 1.05 })
  yield 0.35
  actor.set({
    crouch: 0,
    scaleY: 1.11,
    scaleX: 0.93,
    armLeft: 168,
    armRight: 166,
    reachLeft: 1,
    reachRight: 1,
    bendLeft: -1,
    bendRight: -1,
    eyeLeft: 0,
    eyeRight: 0,
    open: 0.35,
  })
  yield actor.between(0.9, 1.7)
  const side = actor.pickSide()
  actor.set({ tilt: 9 * side })
  yield 0.55
  actor.set({ tilt: -8 * side })
  yield 0.55
}

/** 鼻歌まじりにゆれる。 */
export function* hum(actor: ActorBody): Move {
  const beats = (3 + Math.floor(actor.random() * 5)) * 2
  const tempo = actor.between(0.26, 0.42)
  actor.set({ note: 1, happy: actor.random() < 0.6 ? 1 : 0, smile: 1 })
  let side = 1
  for (let step = 0; step < beats; step++) {
    const odd = step % 2 === 1
    actor.set({
      tilt: side * 6,
      armLeft: 30 + side * 20,
      armRight: 30 - side * 20,
      reachLeft: 0.75,
      reachRight: 0.75,
      crouch: odd ? 0.12 : 0,
    })
    side = -side
    yield tempo
  }
}

export function* scratch(actor: ActorBody): Move {
  actor.set({
    armRight: 196,
    reachRight: 0.8,
    bendRight: -1,
    tilt: -4,
    lookX: 0.6,
    lookY: -0.6,
    smile: 0.1,
  })
  yield 0.45
  const times = 3 + Math.floor(actor.random() * 5)
  for (let step = 0; step < times; step++) {
    const odd = step % 2 === 1
    actor.set({ reachRight: odd ? 0.68 : 0.86, armRight: odd ? 190 : 200 })
    yield 0.13
  }
  yield actor.between(0.1, 0.6)
}

export function* sneeze(actor: ActorBody): Move {
  actor.set({
    eyeLeft: 0.3,
    eyeRight: 0.3,
    open: 0.4,
    tilt: -7,
    scaleY: 1.05,
    scaleX: 0.97,
    brow: 1,
  })
  yield actor.between(0.5, 0.9)
  actor.set({ open: 0.7, tilt: -11 })
  yield 0.35
  actor.set({
    eyeLeft: 0,
    eyeRight: 0,
    open: 0.1,
    tilt: 13,
    scaleY: 0.86,
    scaleX: 1.12,
    crouch: 0.3,
  })
  yield 0.22
  actor.set({ tilt: 0, scaleY: 1, scaleX: 1, crouch: 0, open: 0 })
  yield 0.5
  actor.set({ eyeLeft: 1, eyeRight: 1, lookX: actor.pickSide() })
  yield 0.6
}

export function* spin(actor: ActorBody): Move {
  actor.set({ crouch: 0.3 })
  yield 0.2
  actor.set({
    crouch: 0,
    yaw: actor.target.yaw + 360 * actor.pickSide(),
    armLeft: 70,
    armRight: 70,
  })
  actor.kick('y', 230)
  yield 1
  actor.set({ smile: 1, happy: 1, armLeft: 40, armRight: 40 })
  yield 0.7
}

export function* hop(actor: ActorBody): Move {
  const times = 1 + Math.floor(actor.random() * 3)
  for (let step = 0; step < times; step++) {
    actor.set({ crouch: 0.42, scaleY: 0.9, scaleX: 1.08, armLeft: 24, armRight: 24 })
    yield 0.15
    actor.set({ crouch: 0, scaleY: 1.07, scaleX: 0.95, armLeft: 95, armRight: 95, smile: 1 })
    actor.kick('y', actor.between(330, 480))
    yield 0.4
  }
  actor.set({ scaleY: 0.93, scaleX: 1.06, crouch: 0.2 })
  yield 0.14
}

export function* sit(actor: ActorBody): Move {
  actor.set({
    crouch: 0.72,
    scaleY: 0.97,
    scaleX: 1.03,
    footLeftX: -12,
    footRightX: 12,
    armLeft: 30,
    armRight: 30,
    reachLeft: 0.7,
    reachRight: 0.7,
    eyeLeft: 0.7,
    eyeRight: 0.7,
  })
  yield actor.between(2, 5)
  actor.set({ lookX: actor.between(-1, 1), lookY: -0.5 })
  yield actor.between(0.8, 2)
}

/** にやりと笑い、肩をゆらす。 */
export function* niyari(actor: ActorBody): Move {
  const side = actor.pickSide()
  actor.set({ lookX: side, lookY: -0.1, yaw: side * 8 })
  yield actor.between(0.3, 0.7)
  actor.set({
    smile: 1,
    grin: 1,
    skew: 1,
    mouthWidth: 1.35,
    eyeLeft: 0.62,
    eyeRight: 0.9,
    tilt: 6 * side,
    armLeft: 46,
    armRight: 46,
    reachLeft: 0.56,
    reachRight: 0.56,
  })
  yield 0.3
  const times = 2 + Math.floor(actor.random() * 3)
  for (let step = 0; step < times; step++) {
    actor.set({ crouch: 0.12, scaleY: 0.96 })
    yield 0.1
    actor.set({ crouch: 0, scaleY: 1.02 })
    yield 0.11
  }
  yield actor.between(0.6, 1.4)
}

/** 胸を張って得意げ。 */
export function* proud(actor: ActorBody): Move {
  actor.set({
    smile: 1,
    skew: 0.7,
    mouthWidth: 1.15,
    eyeLeft: 0.52,
    eyeRight: 0.52,
    lookY: 0.5,
    tilt: -7,
    armLeft: 54,
    reachLeft: 0.5,
    armRight: 54,
    reachRight: 0.5,
    scaleY: 1.06,
    scaleX: 0.97,
    spark: 1,
  })
  actor.kick('y', 130)
  yield actor.between(1.4, 2.4)
}

/** 目をそらして口笛でごまかす。 */
export function* dodge(actor: ActorBody): Move {
  const side = actor.pickSide()
  actor.set({
    smile: 0.1,
    open: 0.24,
    mouthWidth: 0.42,
    lookX: side,
    lookY: -0.7,
    yaw: side * 18,
    tilt: -5 * side,
    sweat: 1,
    note: 1,
    reachLeft: 0.7,
    reachRight: 0.7,
    armLeft: 22,
    armRight: 22,
  })
  const times = 3 + Math.floor(actor.random() * 3)
  for (let step = 0; step < times; step++) {
    const odd = step % 2 === 1
    actor.set({ crouch: odd ? 0.1 : 0, tilt: -5 * side + (odd ? 4 : -2) })
    yield 0.34
    if (step === 1 && actor.random() < 0.7) {
      actor.set({ lookX: -side * 0.8, lookY: 0 })
      yield 0.28
      actor.set({ lookX: side, lookY: -0.7 })
    }
  }
}

export function* wave(actor: ActorBody): Move {
  actor.set({ armRight: 160, bendRight: -1, open: 0.55, smile: 1, tilt: -5 })
  const times = 4 + Math.floor(actor.random() * 4)
  for (let step = 0; step < times; step++) {
    const odd = step % 2 === 1
    actor.set({ armRight: odd ? 136 : 172 })
    yield 0.17
  }
  yield 0.4
}

export function* think(actor: ActorBody): Move {
  actor.set({
    armRight: -72,
    reachRight: 0.72,
    bendRight: -1,
    armLeft: 50,
    reachLeft: 0.5,
    lookX: -0.5,
    lookY: -0.8,
    smile: 0,
    mouthWidth: 0.6,
    brow: 0.8,
    think: 1,
    tilt: 6,
  })
  yield actor.between(1.2, 2)
  actor.set({ lookX: 0.6, tilt: -4 })
  yield actor.between(1, 1.8)
}

export function* solved(actor: ActorBody): Move {
  actor.set({ crouch: 0.4, wide: 1, bang: 1 })
  yield 0.25
  for (let jump = 0; jump < 3; jump++) {
    actor.set({
      crouch: 0,
      bang: 0,
      wide: 0,
      armLeft: 152,
      armRight: 152,
      bendLeft: -1,
      bendRight: -1,
      happy: 1,
      open: 0.9,
      smile: 1,
      mouthWidth: 1.15,
      spark: 1,
      scaleY: 1.05,
      scaleX: 0.96,
    })
    actor.kick('y', 400)
    yield 0.42
    actor.set({ scaleY: 0.93, scaleX: 1.06 })
    yield 0.1
  }
  actor.set({ scaleY: 1, scaleX: 1 })
  yield 1
}

export function* trouble(actor: ActorBody): Move {
  actor.set({
    armLeft: 52,
    reachLeft: 0.5,
    armRight: 52,
    reachRight: 0.5,
    smile: -0.9,
    mouthWidth: 0.75,
    brow: -1,
    sweat: 1,
    lookY: 0.35,
    tilt: -4,
    scaleY: 0.97,
    scaleX: 1.02,
    eyeLeft: 0.85,
    eyeRight: 0.85,
  })
  yield 1.1
  actor.set({ tilt: 4, lookX: 0.6 })
  yield 0.9
  actor.set({ tilt: -3, lookX: -0.6 })
  yield 0.9
}
