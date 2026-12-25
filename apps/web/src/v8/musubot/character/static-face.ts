import { staticFaceMarkup } from './markup'

let drawn = 0

/** 動かさない小さな顔を描く。svg は viewBox="0 0 64 64"。 */
export function drawStaticFace(svg: SVGSVGElement): void {
  drawn += 1
  svg.innerHTML = staticFaceMarkup(`musubot-face-${drawn}`)
}
