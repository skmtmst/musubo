// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { qrModules } from '@/lib/qr-image'
import {
  POSTER_COPY_MAX, POSTER_DESIGNS, POSTER_LANGUAGES, POSTER_PAPERS, posterFileName, posterSamples, posterWords, translateCopy,
} from './poster-design'
import { drawPoster, posterFile, posterFont, type Poster } from './poster-draw'
import { jpegToPdf } from './poster-pdf'
import { readQr, type Bitmap } from '@/test-utils/qr-reader'

interface Box { x: number; y: number; width: number; height: number; color: string }
interface Text { text: string; y: number; width: number; size: number; color: string }

/** 塗った四角と書いた文字を写す描画先。文字の幅は、全角を文字の大きさ・半角をその 0.6 として数える。 */
function recorder() {
  const boxes: Box[] = []
  const texts: Text[] = []
  const sizeOf = (font: string) => Number(/([\d.]+)px/.exec(font)?.[1] ?? 0)
  const measure = (text: string, font: string) => Array.from(text).reduce((sum, char) => sum + (char.charCodeAt(0) < 0x100 ? 0.6 : 1), 0) * sizeOf(font)
  let round: Omit<Box, 'color'> | null = null
  const context = {
    fillStyle: '', font: '', textAlign: '', textBaseline: '',
    beginPath() { round = null },
    roundRect(x: number, y: number, width: number, height: number) { round = { x, y, width, height } },
    fill() { if (round) boxes.push({ ...round, color: this.fillStyle }) },
    fillRect(x: number, y: number, width: number, height: number) { boxes.push({ x, y, width, height, color: this.fillStyle }) },
    measureText(text: string) { return { width: measure(text, this.font) } },
    fillText(text: string, _x: number, y: number) { texts.push({ text, y, width: measure(text, this.font), size: sizeOf(this.font), color: this.fillStyle }) },
  }
  const canvas = { width: 0, height: 0, getContext: () => context } as unknown as HTMLCanvasElement
  return { canvas, boxes, texts }
}

/** 白い角丸の中だけを画素にする。後から塗った色が勝つ。 */
function qrBitmap(boxes: Box[]): { card: Box; image: Bitmap } {
  const [, card, ...cells] = boxes
  const dark = new Uint8Array(card.width * card.height)
  for (const cell of cells) for (let y = 0; y < cell.height; y += 1) {
    dark.fill(1, (cell.y - card.y + y) * card.width + cell.x - card.x, (cell.y - card.y + y) * card.width + cell.x - card.x + cell.width)
  }
  return { card, image: { width: card.width, height: card.height, isDark: (x, y) => dark[y * card.width + x] === 1 } }
}

const URL_SHORT = 'https://api.example.com/r/shop'
const URL_LONG = 'https://line-harness-worker.example-account.workers.dev/r/autumn-campaign_2026-store-front'
const base = { shopName: 'THE SHED', copy: 'うれしい情報をLINEでお届け！' }

afterEach(() => vi.restoreAllMocks())

describe('ポスターの QR', () => {
  const cases = POSTER_DESIGNS.flatMap((design) => POSTER_PAPERS.flatMap((paper) => POSTER_LANGUAGES.map((language) =>
    [design.label, paper.fileLabel, language.label, design.value, paper.value, language.value] as const)))
  it.each(cases)('%s・%s・%s の紙から、保存ずみのURLが読める', async (_d, _p, _l, design, paper, language) => {
    for (const url of [URL_SHORT, URL_LONG]) {
      const { canvas, boxes, texts } = recorder()
      drawPoster(canvas, { ...base, design, paper, language, qr: await qrModules(url) }, POSTER_PAPERS.find((item) => item.value === paper)!.pixels[0], 'sans-serif')
      const { card, image } = qrBitmap(boxes)
      expect(readQr(image)).toBe(url)
      // 読み取りに要る余白（4ます）と、白地に黒。
      const cell = boxes[2].width
      expect(Number.isInteger(cell)).toBe(true)
      expect(Math.min(...boxes.slice(2).map((box) => box.x - card.x))).toBe(cell * 4)
      expect([card.color, boxes[2].color]).toEqual(['#FFFFFF', '#111111'])
      // 文字は紙の中に収まり、QR に重ならない。
      expect(texts).toHaveLength(5)
      for (const text of texts) {
        expect(text.width).toBeLessThanOrEqual(canvas.width * 0.88)
        expect(text.y + text.size / 2 <= card.y || text.y - text.size / 2 >= card.y + card.height, text.text).toBe(true)
      }
      const sorted = [...texts].sort((a, b) => a.y - b.y)
      sorted.slice(1).forEach((text, index) => expect(text.y - text.size / 2, text.text).toBeGreaterThanOrEqual(sorted[index].y + sorted[index].size / 2 - 1))
    }
  })
  it('1ますでも白黒が違えば、別の文字として読まれる', async () => {
    const qr = await qrModules(URL_SHORT)
    const { canvas, boxes } = recorder()
    const row = qr.size - 4
    drawPoster(canvas, { ...base, design: 'green', paper: 'A4', language: 'ja', qr: { size: qr.size, isDark: (r, c) => (r === row && c === qr.size - 1) !== qr.isDark(r, c) } }, 2480, 'sans-serif')
    let read = ''
    try { read = readQr(qrBitmap(boxes).image) } catch { read = '読めない' }
    expect(read).not.toBe(URL_SHORT)
  })
})

describe('ポスターの文字', () => {
  const draw = async (poster: Partial<Poster>) => {
    const target = recorder()
    drawPoster(target.canvas, { ...base, design: 'green', paper: 'A4', language: 'ja', qr: await qrModules(URL_SHORT), ...poster }, 1000, 'sans-serif')
    return target.texts
  }
  it('長い店の名前とキャッチコピーは紙に収まる', async () => {
    const texts = await draw({ shopName: 'とても長い名前のレストラン＆カフェ'.repeat(4), copy: 'あ'.repeat(POSTER_COPY_MAX) })
    expect(texts[0].text.endsWith('…')).toBe(true)
    expect(texts.map((text) => text.text)).toContain('あ'.repeat(POSTER_COPY_MAX))
    for (const text of texts) expect(text.width).toBeLessThanOrEqual(880)
  })
  it('店の名前とキャッチコピーが空なら、その行を出さない', async () => {
    expect((await draw({ shopName: '', copy: ' ' })).map((text) => text.text)).toEqual(['友だち', '募集中', 'カメラで読み取って［追加］を押すだけ'])
  })
  it('かなを含む文は、言葉を変えても画面の書体で書く', () => {
    expect(posterFont('カフェ', 'ko', 'Page')).toBe('Page')
    expect(posterFont('친구', 'ko', 'Page')).toMatch(/Apple SD Gothic Neo.*Page$/)
    expect(posterFont('友だち', 'ja', 'Page')).toBe('Page')
  })
  it('見本は4つ。クーポンの見本はクーポン付きの時だけで、どれも字数に収まる', () => {
    for (const { value } of POSTER_LANGUAGES) {
      expect(posterSamples(value, false)).toHaveLength(4)
      expect(posterSamples(value, true)).toEqual([...posterSamples(value, false), posterWords(value).couponSample])
      for (const sample of posterSamples(value, true)) expect(sample.length, sample).toBeLessThanOrEqual(POSTER_COPY_MAX)
    }
  })
  it('言葉を変えると見本は同じ順番の物へ移り、自分で書いた文は残る', () => {
    expect(translateCopy('LINEからかんたん予約！', 'ja', 'en')).toBe('Easy booking on LINE!')
    expect(translateCopy('平日はランチ割引', 'ja', 'en')).toBe('平日はランチ割引')
  })
  it('ファイル名に使えない記号を置き換える', () => {
    expect(posterFileName('店頭/レジ:横', 'postcard', 'pdf')).toBe('友だち募集ポスター_店頭-レジ-横_はがき.pdf')
  })
})

describe('保存するファイル', () => {
  it.each(POSTER_PAPERS)('$fileLabel は 300dpi の画像を紙いっぱいに置いた1ページの PDF になる', async ({ value, mm, pixels }) => {
    const { canvas } = recorder()
    const jpeg = new Uint8Array([0xff, 0xd8, 0, 0x0a, 0x80, 0xff, 0xd9])
    const types: string[] = []
    Object.assign(canvas, { toBlob: (done: (blob: Blob) => void, type: string) => { types.push(type); done(new Blob([jpeg], { type })) } })
    const create = document.createElement.bind(document)
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => tag === 'canvas' ? canvas : create(tag)) as typeof document.createElement)
    const poster: Poster = { ...base, design: 'warm', paper: value, language: 'ja', qr: await qrModules(URL_SHORT) }
    const pdf = await posterFile(poster, 'pdf', 'sans-serif')
    expect([canvas.width, canvas.height]).toEqual(pixels)
    expect(pixels.map((count, index) => Math.round(count / (mm[index] / 25.4)))).toEqual([300, 300])
    expect(pdf.type).toBe('application/pdf')
    const bytes = new Uint8Array(await pdf.arrayBuffer())
    const text = new TextDecoder('latin1').decode(bytes)
    const box = /MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/.exec(text)!
    expect(Number(box[1]) / 72 * 25.4).toBeCloseTo(mm[0], 1)
    expect(Number(box[2]) / 72 * 25.4).toBeCloseTo(mm[1], 1)
    expect(text).toContain(`q ${box[1]} 0 0 ${box[2]} 0 0 cm`)
    const image = text.indexOf('stream\n') + 'stream\n'.length
    expect([...bytes.slice(image, image + jpeg.length)]).toEqual([...jpeg])
    expect((await posterFile(poster, 'png', 'sans-serif')).type).toBe('image/png')
    expect(types).toEqual(['image/jpeg', 'image/png'])
  })
  it('PDF の索引は、それぞれの部品の先頭を指す', async () => {
    const text = new TextDecoder('latin1').decode(await jpegToPdf(new Uint8Array(300).fill(200), { pixels: [10, 14], mm: [100, 148] }).arrayBuffer())
    const start = Number(/startxref\n(\d+)/.exec(text)![1])
    expect(text.slice(start, start + 4)).toBe('xref')
    const offsets = [...text.slice(start).matchAll(/^(\d{10}) 00000 n /gm)].map((match) => Number(match[1]))
    expect(offsets).toHaveLength(5)
    offsets.forEach((offset, index) => expect(text.slice(offset).startsWith(`${index + 1} 0 obj`)).toBe(true))
  })
})
