import { Actor } from './actor'
import type {
  MusubotFace,
  MusubotMove,
  StandCharacter,
  StandCharacterOptions,
} from './character-types'
import { FACE_POSES } from './face-poses'
import { StageClock, StandStage, followPointer } from './stage'

const FOLLOW_REACH = 600
/** せり上がりきる少し前にあいさつを始めると、飛び出してきたように見える。 */
const GREETING_DELAY = 350
const SMALLEST_TICK = 0.002
/** 足場より下の、枠に隠れて見えない深さ。 */
const HIDDEN_DEPTH = 130

/** svg は viewBox="0 0 190 128"。 */
export function createStandCharacter(
  svg: SVGSVGElement,
  { random }: StandCharacterOptions = {},
): StandCharacter {
  const actor = new Actor('stand', random)
  actor.lively = 0.9
  actor.room = [-20, 20]
  const stage = new StandStage(svg)
  let depth = HIDDEN_DEPTH
  let riseSpeed = 0
  let isRising = false
  let face: MusubotFace = 'idle'
  let repeating: MusubotMove | null = null
  let greeting: ReturnType<typeof setTimeout> | undefined

  function advance(seconds: number) {
    const tick = seconds || SMALLEST_TICK
    actor.step(tick / 2)
    actor.step(tick / 2)
    if (isRising) {
      riseSpeed += (-depth * 120 - riseSpeed * 13) * seconds
      depth += riseSpeed * seconds
    }
    if (repeating && !actor.isActing) actor.run(repeating)
  }

  function draw(seconds: number) {
    if (clock.isStill) {
      depth = 0
      actor.holdStill(FACE_POSES[face])
    } else advance(seconds)
    stage.draw(actor.pose, `translate(95 ${126 + depth}) scale(0.385)`)
  }

  function play(move: MusubotMove, nextFace: MusubotFace, loop = false) {
    face = nextFace
    repeating = loop ? move : null
    if (clock.isStill) draw(0)
    else actor.run(move)
  }

  const clock = new StageClock(svg, draw)
  const stopFollowing = followPointer(stage.puppet.element, FOLLOW_REACH, (x, y) =>
    actor.lookToward(x, y),
  )
  clock.start()

  return {
    rise() {
      depth = HIDDEN_DEPTH
      riseSpeed = 0
      isRising = true
      actor.stop()
      actor.restFor(3)
      clearTimeout(greeting)
      greeting = setTimeout(() => play('wave', 'hello'), GREETING_DELAY)
    },
    play,
    destroy() {
      clearTimeout(greeting)
      clock.destroy()
      stopFollowing()
      stage.destroy()
    },
  }
}
