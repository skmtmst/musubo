import { Actor } from './actor'
import type { CornerCharacter, CornerCharacterOptions } from './character-types'
import { NorenSwing } from './scene'
import { StageClock, WindowStage, followPointer } from './stage'

interface Spot {
  x: number
  z: number
  room: readonly [number, number]
}

const INSIDE: Spot = { x: 0, z: 1.62, room: [-30, 30] }
const OUTSIDE: Spot = { x: -168, z: 0.06, room: [-560, -110] }
/** のれんの奥。会話の窓を閉じた時は、ここから歩いて出てくる。 */
const BEHIND_NOREN_Z = 2.6
const FIRST_TRIP_IN = 5
const FOLLOW_REACH = 700
const CALM_LIVELINESS = 0.3
/** 開いた直後など、まだ時間が進んでいない時にも最初の姿勢を作るための長さ。 */
const SMALLEST_TICK = 0.002

/** svg は viewBox="0 0 230 210"。 */
export function createCornerCharacter(
  svg: SVGSVGElement,
  { canStepOut, random }: CornerCharacterOptions,
): CornerCharacter {
  const actor = new Actor('inside', random)
  const noren = new NorenSwing()
  const stage = new WindowStage(svg)
  let isOpen = false
  let isBusy = false
  let nextTripIn = FIRST_TRIP_IN
  let time = 0

  function settleAt(spot: Spot) {
    actor.homeX = spot.x
    actor.homeZ = spot.z
    actor.room = spot.room
    actor.place = spot === OUTSIDE ? 'outside' : 'inside'
  }

  function stepOut() {
    settleAt(OUTSIDE)
    actor.wide = canStepOut(true)
    actor.followUp = null
    actor.run('travel')
    if (actor.wide && actor.random() < 0.5) actor.followUp = 'koro'
    nextTripIn = actor.between(9, 18)
  }

  /** hurried は、足元をすぐ空けたい時。転がって帰る寄り道をしない。 */
  function goInside(hurried: boolean) {
    settleAt(INSIDE)
    actor.wide = false
    actor.followUp = null
    actor.run(!hurried && actor.random() < 0.5 ? 'rollin' : 'travel')
    nextTripIn = actor.between(12, 30)
  }

  const isOutside = () => actor.place === 'outside'

  function considerTrip(seconds: number) {
    if (isOpen || isBusy) return
    nextTripIn -= seconds
    if (nextTripIn >= 0 || actor.isActing) return
    if (isOutside()) goInside(false)
    else if (canStepOut(false)) stepOut()
    else nextTripIn = actor.between(4, 9)
  }

  const clock = new StageClock(svg, (seconds) => {
    if (clock.isStill) {
      settleAt(INSIDE)
      actor.x = INSIDE.x
      actor.z = INSIDE.z
      actor.holdStill()
    } else {
      time += seconds
      const tick = seconds || SMALLEST_TICK
      actor.step(tick / 2)
      actor.step(tick / 2)
      considerTrip(seconds)
    }
    stage.draw(actor.pose, actor.x, actor.z, noren.step(actor.x, actor.z, seconds, time))
  })
  const stopFollowing = followPointer(stage.puppet.element, FOLLOW_REACH, (x, y) =>
    actor.lookToward(x, y),
  )

  settleAt(INSIDE)
  actor.x = INSIDE.x
  actor.z = INSIDE.z
  clock.start()

  return {
    setOpen(open) {
      if (open === isOpen) return
      isOpen = open
      if (open) {
        if (isOutside()) goInside(true)
        return
      }
      settleAt(INSIDE)
      actor.x = INSIDE.x
      actor.z = BEHIND_NOREN_Z
      actor.stop()
      actor.run('travel')
      nextTripIn = actor.between(8, 16)
    },
    setBusy(busy) {
      if (busy === isBusy) return
      isBusy = busy
      actor.lively = busy ? CALM_LIVELINESS : 1
      if (busy && isOutside()) goInside(true)
      if (!busy) nextTripIn = Math.max(nextTripIn, 6)
    },
    recheck() {
      if (isOutside() && !canStepOut(false)) goInside(true)
    },
    destroy() {
      clock.destroy()
      stopFollowing()
      stage.destroy()
    },
  }
}
