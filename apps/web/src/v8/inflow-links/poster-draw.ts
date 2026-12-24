import type { QrModules } from '@/lib/qr-image'
import { posterColors, posterPaper, posterWords, type PosterDesign, type PosterLanguage, type PosterPaper } from './poster-design'
import { jpegToPdf } from './poster-pdf'

export interface Poster {
  design: PosterDesign
  paper: PosterPaper
  language: PosterLanguage
  /** 空の時は、店の名前の行を出さない。 */
  shopName: string
  copy: string
  qr: QrModules
}

/** 読み取り機が QR の端を見つけるための余白（ますの数）。 */
const QUIET = 4
const QR_DARK = '#111111'
const QR_LIGHT = '#FFFFFF'

/** 紙の高さに対する位置（文字は中心）と、紙の幅に対する文字の大きさ。 */
const LAYOUT = {
  textWidth: 0.86,
  name: { y: 0.09, size: 0.052, min: 0.028 },
  headline: { y: [0.2, 0.352], size: 0.198 },
  copy: { y: 0.482, size: 0.062, min: 0.03 },
  qr: { y: 0.698, width: 0.46 },
  guide: { y: 0.922, size: 0.034, min: 0.02 },
} as const

const LOCAL_FONTS: Partial<Record<PosterLanguage, string>> = {
  zh: '"PingFang TC", "Microsoft JhengHei", "Noto Sans TC", "Noto Sans CJK TC"',
  ko: '"Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans KR", "Noto Sans CJK KR"',
}

/** 日本語の書体に無い字だけが別の書体で混ざらないよう、行ごとに書体を決める。 */
export function posterFont(text: string, language: PosterLanguage, pageFont: string): string {
  const local = LOCAL_FONTS[language]
  return local && !/[\u3040-\u30ff]/.test(text) ? `${local}, ${pageFont}` : pageFont
}

interface Line { text: string; font: string; weight: number; size: number; min: number; y: number; color: string }

function posterLines(poster: Poster, width: number, height: number, pageFont: string): Line[] {
  const words = posterWords(poster.language)
  const colors = posterColors(poster.design)
  const local = (text: string) => posterFont(text, poster.language, pageFont)
  const lines: Line[] = [
    { text: poster.shopName.trim(), font: pageFont, weight: 700, size: LAYOUT.name.size, min: LAYOUT.name.min, y: LAYOUT.name.y, color: colors.name },
    ...words.headline.map((text, index) => ({ text, font: local(text), weight: 900, size: LAYOUT.headline.size, min: 0, y: LAYOUT.headline.y[index], color: colors.headline })),
    { text: poster.copy.trim(), font: local(poster.copy), weight: 800, size: LAYOUT.copy.size, min: LAYOUT.copy.min, y: LAYOUT.copy.y, color: colors.copy },
    { text: words.guide, font: local(words.guide), weight: 700, size: LAYOUT.guide.size, min: LAYOUT.guide.min, y: LAYOUT.guide.y, color: colors.guide },
  ]
  return lines.filter((line) => line.text).map((line) => ({ ...line, size: line.size * width, min: line.min * width, y: line.y * height }))
}

/** 幅に収まるまで文字を小さくし、読める大きさを割る時は末尾を「…」にする。 */
function drawLine(context: CanvasRenderingContext2D, line: Line, width: number) {
  const max = width * LAYOUT.textWidth
  const setSize = (size: number) => { context.font = `${line.weight} ${size}px ${line.font}` }
  setSize(line.size)
  const natural = context.measureText(line.text).width
  let text = line.text
  if (natural > max) {
    setSize(Math.max(line.min, line.size * max / natural))
    if (context.measureText(text).width > max * 1.01) {
      const characters = Array.from(text)
      while (characters.length > 1 && context.measureText(`${characters.join('')}…`).width > max) characters.pop()
      text = `${characters.join('')}…`
    }
  }
  context.fillStyle = line.color
  context.fillText(text, width / 2, line.y)
}

/** 1ますを整数の画素で塗る。端がにじまないので、小さい紙でも読み取れる。 */
function drawQr(context: CanvasRenderingContext2D, qr: QrModules, width: number, height: number) {
  const cells = qr.size + QUIET * 2
  const cell = Math.max(1, Math.floor(width * LAYOUT.qr.width / cells))
  const side = cell * cells
  const left = Math.round((width - side) / 2)
  const top = Math.round(height * LAYOUT.qr.y - side / 2)
  context.fillStyle = QR_LIGHT
  context.beginPath()
  context.roundRect(left, top, side, side, cell * 2)
  context.fill()
  context.fillStyle = QR_DARK
  for (let row = 0; row < qr.size; row += 1) {
    for (let column = 0; column < qr.size; column += 1) {
      if (qr.isDark(row, column)) context.fillRect(left + (column + QUIET) * cell, top + (row + QUIET) * cell, cell, cell)
    }
  }
}

/** 見本・画像・PDF が同じ絵になるよう、描くのはここだけにする。 */
export function drawPoster(canvas: HTMLCanvasElement, poster: Poster, width: number, pageFont: string) {
  const [paperWidth, paperHeight] = posterPaper(poster.paper).pixels
  const height = Math.round(width * paperHeight / paperWidth)
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('canvas is not available')
  context.fillStyle = posterColors(poster.design).ground
  context.fillRect(0, 0, width, height)
  context.textAlign = 'center'
  context.textBaseline = 'middle'
  for (const line of posterLines(poster, width, height, pageFont)) drawLine(context, line, width)
  drawQr(context, poster.qr, width, height)
}

/** 使う字の書体を先に読む。読めない時も端末の書体で描けるので止めない。 */
export async function loadPosterFonts(poster: Poster, pageFont: string): Promise<void> {
  if (!document.fonts?.load) return
  await Promise.all(posterLines(poster, 100, 140, pageFont).map((line) =>
    document.fonts.load(`${line.weight} 100px ${line.font}`, line.text).catch(() => undefined)))
}

function canvasBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob(
    (blob) => blob ? resolve(blob) : reject(new Error('poster image is empty')), type, quality))
}

/** 印刷に使う大きさ（300dpi）で作る。 */
export async function posterFile(poster: Poster, format: 'png' | 'pdf', pageFont: string): Promise<Blob> {
  const paper = posterPaper(poster.paper)
  await loadPosterFonts(poster, pageFont)
  const canvas = document.createElement('canvas')
  drawPoster(canvas, poster, paper.pixels[0], pageFont)
  if (format === 'png') return canvasBlob(canvas, 'image/png')
  const jpeg = await canvasBlob(canvas, 'image/jpeg', 0.95)
  return jpegToPdf(new Uint8Array(await jpeg.arrayBuffer()), { pixels: [canvas.width, canvas.height], mm: paper.mm })
}
