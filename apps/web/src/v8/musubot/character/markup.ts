import { INK, MOUTH_RED, NORI_GREEN, PAPER, STAR_GOLD, SWEAT_BLUE } from './design'
import { frame } from './frame'
import type { Frame } from './frame-types'

const line = (width: number) =>
  `fill="none" stroke="${INK}" stroke-width="${width}" stroke-linecap="round"`

const limb = (name: string) =>
  `<g data-part="${name}"><path data-part="${name}Line" fill="${INK}"/><path data-part="${name}End" fill="${INK}"/></g>`

const eye = (name: string, clipId: string) => `<g data-part="${name}">
<clipPath id="${clipId}"><path data-part="${name}Clip"/></clipPath>
<path data-part="${name}White" fill="${PAPER}" stroke="${INK}" stroke-width="4.6" stroke-linejoin="round"/>
<g clip-path="url(#${clipId})"><path data-part="${name}Pupil" fill="${INK}"/></g>
<path data-part="${name}Lid" ${line(6.4)}/>
<path data-part="${name}Closed" fill="none" stroke="${INK}" stroke-linecap="round" stroke-linejoin="round"/>
</g>`

const mouth = (clipId: string) => `<g data-part="mouth">
<clipPath id="${clipId}"><path data-part="mouthClip"/></clipPath>
<path data-part="mouthInside" fill="${INK}"/>
<g clip-path="url(#${clipId})"><ellipse data-part="tongue" fill="${MOUTH_RED}"/></g>
<path data-part="grin" fill="${PAPER}"/>
<path data-part="teeth" fill="${PAPER}" stroke="${INK}" stroke-width="3" stroke-linejoin="round"/>
<path data-part="grinGaps" ${line(2.8)}/>
<path data-part="mouthLine" ${line(4.4)} stroke-linejoin="round"/>
</g>`

/** のりの「m」。左の山は緑、右の山は黒で、片方だけ色が違うのがこのキャラの目印。 */
const NORI = `<path data-part="noriLeft" fill="${NORI_GREEN}" stroke="${INK}" stroke-width="3.6" stroke-linejoin="round"/><path data-part="noriRight" fill="${INK}"/>`

/** 胴体と顔だけ。idPrefix は、同じ画面の別の絵と切り抜きの id がぶつからないように呼ぶ側で変える。 */
const bodyMarkup = (
  idPrefix: string,
) => `<defs><clipPath id="${idPrefix}-body"><path data-part="bodyClip"/></clipPath></defs>
<g data-part="body">
<path data-part="bodyOutline" fill="${INK}"/><path data-part="bodyFill" fill="${PAPER}"/>
<g clip-path="url(#${idPrefix}-body)"><path data-part="riceTicks" ${line(2.8)}/>${NORI}</g>
<g data-part="face">${eye('eyeLeft', `${idPrefix}-eye-left`)}${eye('eyeRight', `${idPrefix}-eye-right`)}${mouth(`${idPrefix}-mouth`)}</g>
</g>`

const star = (index: number) =>
  `<path data-part="star${index}" d="M0 -14L4 -4L14 -3L6 4L9 14L0 8L-9 14L-6 4L-14 -3L-4 -4Z" fill="${STAR_GOLD}" stroke="${INK}" stroke-width="3.6" stroke-linejoin="round"/>`

const EACH = [1, 2, 3]

const EFFECTS = `<path data-part="sweat" d="M0 -11C8 0 10 5 9 10A9 9 0 0 1 -9 10C-10 5 -7 0 0 -11Z" fill="${SWEAT_BLUE}" stroke="${INK}" stroke-width="3.6" stroke-linejoin="round"/>
<g data-part="zzz" ${line(4.6)} stroke-linejoin="round">${EACH.map((index) => `<path data-part="zzz${index}" d="M-7 -7L7 -8L-7 7L8 6"/>`).join('')}</g>
<g data-part="think" fill="${INK}">${EACH.map((index) => `<circle data-part="thinkDot${index}" r="5.5"/>`).join('')}</g>
<g data-part="sparkle">${EACH.map(star).join('')}</g>
<g data-part="note"><path data-part="noteMark" d="M0 0L1 -23Q9 -20 13 -12M-5 -1a5.5 4.5 0 1 0 5 1" ${line(4.6)}/></g>
<g data-part="dust"><path data-part="dustLines" ${line(4.4)}/></g>
<g data-part="bang"><path data-part="bangLines" d="M-14 -7L-21 -21M0 -11V-28M14 -7L21 -21" ${line(5.4)}/></g>`

/** キャラ1体ぶんの部品。並び順が重なり順になる（足と後ろの腕、体、前の腕、印）。 */
export const characterMarkup = (idPrefix: string) => `${limb('legLeft')}${limb('legRight')}
${limb('armBackLeft')}${limb('armBackRight')}
${bodyMarkup(idPrefix)}
${limb('armFrontLeft')}${limb('armFrontRight')}
${EFFECTS}`

function withAttributes(markup: string, parts: Frame) {
  return markup.replace(/data-part="(\w+)"/g, (_, name: string) =>
    Object.entries(parts[name] ?? {})
      .map(([key, value]) => `${key}="${value}"`)
      .join(' '),
  )
}

/** 動かさない小さな顔。手足のない姿で、svg は viewBox="0 0 64 64" にする。 */
export function staticFaceMarkup(idPrefix: string) {
  const face = withAttributes(bodyMarkup(idPrefix), frame({ tuck: 1 }))
  return `<g transform="translate(32 60) scale(0.27)">${face}</g>`
}
