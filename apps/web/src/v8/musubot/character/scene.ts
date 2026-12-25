import { INK } from './design'
import { round1, round3 } from './geometry'

/**
 * 右下の丸窓。丸の中が「奥」で、床を歩いて手前へ出るほど大きくなる。
 * z は奥行きで、大きいほど奥。大きさ・足元の高さ・重なりの3つで立体に見せる。
 */
const WALL = '#d6f0e1'
const FLOOR = '#b9e2cb'
const FLOOR_LINE = '#6cbb92'
const BEHIND = '#12382c'
const BEHIND_FLOOR = '#1f5743'
const NOREN = '#2f9e62'

const WINDOW = { centerX: 180, centerY: 152, radius: 36 }

const UNIT = WINDOW.radius / 38
const SCALE = 0.42 * UNIT
const LINE = 0.5 * UNIT
const HORIZON_Y = WINDOW.centerY - 2 * UNIT
const NEAR_FLOOR_Y = WINDOW.centerY + 54 * UNIT
const DEPTH_STRENGTH = 0.62
/** 壁と床を描く広さ。丸で切り抜くので、丸より大きければよい。 */
const CANVAS = 400

interface Door {
  x: number
  z: number
}

export const DOOR: Door = { x: 0, z: 3.2 }
const DOOR_WIDTH = 250
const DOOR_HEIGHT = 330
/** これより手前にいる間は、丸窓のふちをまたいで外側に描く。 */
const RIM_Z = 0.99

function project(x: number, z: number) {
  const nearness = 1 / (1 + z * DEPTH_STRENGTH)
  return {
    x: WINDOW.centerX + x * nearness * SCALE,
    y: HORIZON_Y + (NEAR_FLOOR_Y - HORIZON_Y) * nearness,
    scale: nearness * SCALE,
  }
}

export function placeAt(x: number, z: number) {
  const point = project(x, z)
  return `translate(${round1(point.x)} ${round1(point.y)}) scale(${round3(point.scale)})`
}

/** 跳び上がるほど、影は小さく薄くなる。 */
export function shadowFor(height: number) {
  const radius = 78 * (1 - Math.min(0.45, height / 260))
  return {
    rx: round1(radius),
    ry: round1(radius * 0.17),
    opacity: (0.2 - Math.min(0.1, height / 900)).toFixed(3),
  }
}

const DOOR_LEFT = project(DOOR.x - DOOR_WIDTH / 2, DOOR.z)
const DOOR_RIGHT = project(DOOR.x + DOOR_WIDTH / 2, DOOR.z)
const DOOR_SPAN = DOOR_RIGHT.x - DOOR_LEFT.x
const DOOR_BOTTOM = DOOR_LEFT.y
const DOOR_TOP = DOOR_BOTTOM - DOOR_HEIGHT * DOOR_LEFT.scale

function behindMarkup() {
  const far = project(DOOR.x, DOOR.z + 0.9)
  const halfFar = DOOR_SPAN * 0.36
  return (
    `<rect x="${-CANVAS}" y="${-CANVAS}" width="${CANVAS * 3}" height="${CANVAS * 3}" fill="${BEHIND}"/>` +
    `<path d="M${round1(DOOR_LEFT.x - 9)} ${round1(DOOR_BOTTOM)}L${round1(far.x - halfFar)} ${round1(far.y)}` +
    `H${round1(far.x + halfFar)}L${round1(DOOR_RIGHT.x + 9)} ${round1(DOOR_BOTTOM)}Z" fill="${BEHIND_FLOOR}"/>`
  )
}

/** 床の落書き線。[横, 奥行き, 長さ]。 */
const FLOOR_MARKS = [
  [-120, 1.5, 60],
  [60, 1.25, 70],
] as const

function roomMarkup() {
  const left = round1(DOOR_LEFT.x)
  const right = round1(DOOR_RIGHT.x)
  const top = round1(DOOR_TOP)
  const bottom = round1(DOOR_BOTTOM)
  const sill = round1(DOOR_BOTTOM + 1)
  const corner = 6 * DOOR_LEFT.scale
  const roundedTop = round1(DOOR_TOP + corner)
  const wide = CANVAS * 3
  const floorLine = `stroke="${FLOOR_LINE}" stroke-width="${round1(3.4 * LINE)}" stroke-linecap="round"`
  const marks = FLOOR_MARKS.map(([x, z, length]) => {
    const { x: startX, y: startY, scale } = project(x, z)
    return (
      `M${round1(startX)} ${round1(startY)}q${round1(length * scale * 0.5)} ${round1(-3 * scale)} ` +
      `${round1(length * scale)} ${round1(scale)}`
    )
  }).join('')
  return (
    `<path fill-rule="evenodd" fill="${WALL}" d="M${-CANVAS} ${-CANVAS}H${wide}V${bottom}H${-CANVAS}Z` +
    `M${left} ${sill}V${roundedTop}Q${left} ${top} ${round1(DOOR_LEFT.x + corner)} ${top}` +
    `H${round1(DOOR_RIGHT.x - corner)}Q${right} ${top} ${right} ${roundedTop}V${sill}Z"/>` +
    `<rect x="${-CANVAS}" y="${bottom}" width="${CANVAS * 4}" height="${CANVAS * 2}" fill="${FLOOR}"/>` +
    `<path d="M${-CANVAS} ${bottom}H${left}M${right} ${bottom}H${wide}" ${floorLine}/>` +
    `<path d="${marks}" ${floorLine} fill="none"/>` +
    `<path d="M${left} ${bottom}V${top}H${right}V${bottom}" fill="none" stroke="${INK}" ` +
    `stroke-width="${round1(4.4 * LINE)}" stroke-linejoin="round" stroke-linecap="round"/>`
  )
}

const NOREN_SHEETS = 3
const NOREN_HEIGHT = (DOOR_BOTTOM - DOOR_TOP) * 0.5
const SHEET_WIDTH = DOOR_SPAN / NOREN_SHEETS
const MARK_SIZE = SHEET_WIDTH * 0.2

function norenMarkup() {
  const sheets = Array.from(
    { length: NOREN_SHEETS },
    () =>
      `<path data-noren fill="${NOREN}" stroke="${INK}" stroke-width="${round1(3.6 * LINE)}" stroke-linejoin="round"/>`,
  ).join('')
  return (
    `${sheets}<path data-noren fill="none" stroke="#fff" stroke-width="${round1(MARK_SIZE * 0.42)}" stroke-linecap="round"/>` +
    `<path d="M${round1(DOOR_LEFT.x - 8 * LINE)} ${round1(DOOR_TOP - 1)}H${round1(DOOR_RIGHT.x + 8 * LINE)}" ` +
    `stroke="${INK}" stroke-width="${round1(6.5 * LINE)}" stroke-linecap="round"/>`
  )
}

/** のれん3枚と、まん中の印の線。swing は 0=たれている、1=めくれている。 */
export function norenPaths(swing: readonly number[]) {
  const hem = (x: number, index: number) => round1(x + Math.sin(index * 2.7) * 1.2)
  const top = round1(DOOR_TOP - 1)
  const sheets = swing.map((amount, index) => {
    const left = DOOR_LEFT.x + SHEET_WIDTH * index
    const right = left + SHEET_WIDTH
    const lifted = Math.max(0, amount)
    const height = NOREN_HEIGHT * (1 - 0.5 * lifted)
    const shift = (index - 1) * SHEET_WIDTH * 0.55 * lifted + amount * 2
    const middle = round1(DOOR_TOP + height * 0.6)
    const bottom = round1(DOOR_TOP + height)
    return (
      `M${hem(left, index)} ${top}H${hem(right, index + 1)}` +
      `Q${round1(right + shift * 0.4)} ${middle} ${round1(right + shift - 1)} ${bottom}` +
      `Q${round1((left + right) / 2 + shift)} ${round1(DOOR_TOP + height + 3 * LINE)} ${round1(left + shift + 1)} ${bottom}` +
      `Q${round1(left + shift * 0.4)} ${middle} ${hem(left, index)} ${top}Z`
    )
  })
  const markX = DOOR_LEFT.x + DOOR_SPAN / 2
  const markY = round1(DOOR_TOP + NOREN_HEIGHT * 0.66 * (1 - 0.4 * Math.max(0, swing[1])))
  const side = round1(MARK_SIZE * 0.9)
  const hump =
    `l0 ${round1(-MARK_SIZE * 0.9)}a${round1(MARK_SIZE * 0.75)} ${round1(MARK_SIZE * 0.85)} 0 0 1 ` +
    `${round1(MARK_SIZE * 1.5)} 0l0 ${side}`
  const mark = `M${round1(markX - MARK_SIZE * 1.5)} ${markY}${hump}M${round1(markX)} ${markY}${hump}`
  return [...sheets, mark]
}

/** のれんの揺れ。だれかがくぐっている間だけ開き、あとは少し揺れて戻る。 */
export class NorenSwing {
  private readonly speed = [0, 0, 0]
  private readonly position = [0, 0, 0]

  step(x: number, z: number, seconds: number, time: number): readonly number[] {
    const distance = Math.abs(z - DOOR.z)
    const passing = distance < 0.34 && Math.abs(x - DOOR.x) < DOOR_WIDTH ? 1 - distance / 0.34 : 0
    this.position.forEach((position, index) => {
      const breeze = Math.sin(time * 0.9 + index) * 0.035
      const goal = passing > 0 ? Math.max(breeze, passing * (index === 1 ? 0.95 : 0.8)) : breeze
      this.speed[index] += ((goal - position) * 90 - this.speed[index] * 5.5) * seconds
      this.position[index] = position + this.speed[index] * seconds
    })
    return this.position
  }
}

export type WindowLayer = 'behind' | 'inside' | 'outside'

export function layerFor(z: number): WindowLayer {
  if (z > DOOR.z) return 'behind'
  return z > RIM_Z ? 'inside' : 'outside'
}

const layer = (name: WindowLayer) => `<g data-layer="${name}"></g>`

/** 丸窓の絵。data-layer の3か所に、奥行きに合わせてキャラを差し入れる。 */
export function windowMarkup(clipId: string) {
  const { centerX, centerY, radius } = WINDOW
  const circle = (extra: number, down: number, attributes: string) =>
    `<circle cx="${centerX}" cy="${centerY + down}" r="${radius + extra}"${attributes}/>`
  return (
    `<defs><clipPath id="${clipId}">${circle(0, 0, '')}</clipPath></defs>` +
    circle(3, 2, ' opacity="0.12"') +
    `<g clip-path="url(#${clipId})">${behindMarkup()}${layer('behind')}${roomMarkup()}${norenMarkup()}${layer('inside')}</g>` +
    circle(0, 0, ` fill="none" stroke="${INK}" stroke-width="3.4"`) +
    layer('outside')
  )
}
