import { ActorBody } from './actor-body'
import { MOVES } from './actor-moves'
import { chooseMove, isBigMove, type Move, type MoveName, type Place } from './move-choice'
import { DEFAULT_POSE, type Pose } from './pose'

/** 出てきてすぐに大げさな動きをしないための、最初の待ち。 */
const FIRST_BIG_MOVE_CREDIT = 45
/** 1コマが長く空いても、動きが飛んで見えない上限。 */
const LONGEST_STEP = 0.05

/** むすぼん1体。言われた動きをし、何もなければ気まぐれに動く。 */
export class Actor extends ActorBody {
  /** 転がれる広さがあるか。 */
  wide = false
  /** 今の動きが終わったら、続けてする動き。 */
  followUp: MoveName | null = null

  private move: Move | null = null
  private waitSeconds = 0
  private nextMoveIn: number
  private recent: MoveName[] = []
  private lastBigMoveAt: number | null = null

  constructor(
    public place: Place,
    random: () => number = Math.random,
  ) {
    super(random)
    this.nextMoveIn = this.between(0.8, 3)
  }

  get isActing() {
    return this.move !== null
  }

  run(name: MoveName) {
    this.relax()
    this.standUp()
    this.current.dizzy = 0
    this.moveName = name
    if (isBigMove(name)) this.lastBigMoveAt = this.time
    this.move = MOVES[name](this)
    this.waitSeconds = 0
  }

  /** 動きを途中でやめて、ふだんの姿勢に戻る。 */
  stop() {
    this.move = null
    this.followUp = null
    this.relax()
    this.standUp()
  }

  /** 次に自分から動き出すまでの秒数。 */
  restFor(seconds: number) {
    this.nextMoveIn = seconds
  }

  /** 動きを減らす設定の時の、止まった姿。 */
  holdStill(pose: Partial<Pose> = {}) {
    this.stop()
    this.pose = { ...DEFAULT_POSE, ...pose }
  }

  step(elapsedSeconds: number) {
    const seconds = Math.min(elapsedSeconds, LONGEST_STEP)
    this.idleSeconds += seconds
    this.advanceClock(seconds)
    if (this.move) this.advanceMove(seconds)
    else {
      this.nextMoveIn -= seconds
      if (this.nextMoveIn < 0) this.run(this.choose())
    }
    this.advanceBody(seconds, this.move === null)
  }

  private advanceMove(seconds: number) {
    this.waitSeconds -= seconds
    for (let turn = 0; this.move && this.waitSeconds <= 0 && turn < 9; turn++) {
      const next = this.move.next()
      if (next.done) this.finishMove()
      else this.waitSeconds += next.value
    }
  }

  private finishMove() {
    this.move = null
    if (this.moveName !== 'still') this.recent = [this.moveName, ...this.recent].slice(0, 2)
    this.relax()
    const pause = 1 - Math.log(1 - this.random() * 0.95) * 2.6
    this.nextMoveIn = pause / Math.max(0.25, this.lively)
    const { followUp } = this
    this.followUp = null
    if (followUp) this.run(followUp)
  }

  private choose() {
    this.lastBigMoveAt ??= this.time - FIRST_BIG_MOVE_CREDIT
    return chooseMove(
      {
        place: this.place,
        wide: this.wide,
        lively: this.lively,
        idleSeconds: this.idleSeconds,
        secondsSinceBigMove: this.time - this.lastBigMoveAt,
        recent: this.recent,
      },
      this.random,
    )
  }
}
