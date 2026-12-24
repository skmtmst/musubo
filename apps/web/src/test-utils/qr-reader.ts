/**
 * 試験だけで使う QR の読み取り。画素から白黒のますを拾い、書かれた文字を取り出す。
 * 作る側（`qrcode`）の処理を使わないので、作り間違いを一緒に見落とさない。
 * 汚れの無い画像だけを読むため、誤り訂正の復元はしない。
 */
export interface Bitmap { width: number; height: number; isDark: (x: number, y: number) => boolean }

/** 版 1〜10・誤り訂正 M の、まとまりごとの文字数（1つ目の組の数・長さ・2つ目の組の数・長さ）。 */
const BLOCKS_M: Record<number, [number, number, number, number]> = {
  1: [1, 16, 0, 0], 2: [1, 28, 0, 0], 3: [1, 44, 0, 0], 4: [2, 32, 0, 0], 5: [2, 43, 0, 0],
  6: [4, 27, 0, 0], 7: [4, 31, 0, 0], 8: [2, 38, 2, 39], 9: [3, 36, 2, 37], 10: [4, 43, 1, 44],
}
const ALIGNMENT: Record<number, number[]> = {
  1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50],
}
const MASKS: ((row: number, column: number) => boolean)[] = [
  (r, c) => (r + c) % 2 === 0, (r) => r % 2 === 0, (_r, c) => c % 3 === 0, (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0, (r, c) => (r * c) % 2 + (r * c) % 3 === 0,
  (r, c) => ((r * c) % 2 + (r * c) % 3) % 2 === 0, (r, c) => ((r + c) % 2 + (r * c) % 3) % 2 === 0,
]

/** 白い余白に囲まれた QR の範囲と、1ますの大きさ。左上の目印の1辺は7ます。 */
function readModules(image: Bitmap): boolean[][] {
  let left = image.width, top = image.height, right = -1, bottom = -1
  for (let y = 0; y < image.height; y += 1) for (let x = 0; x < image.width; x += 1) {
    if (!image.isDark(x, y)) continue
    left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y)
  }
  let run = 0
  while (image.isDark(left + run, top)) run += 1
  const cell = run / 7
  const size = Math.round((right - left + 1) / cell)
  if (size !== Math.round((bottom - top + 1) / cell) || (size - 17) % 4 !== 0) throw new Error(`QR の形ではありません（${size}ます）`)
  return Array.from({ length: size }, (_, row) => Array.from({ length: size }, (_, column) =>
    image.isDark(Math.floor(left + (column + 0.5) * cell), Math.floor(top + (row + 0.5) * cell))))
}

function isFunctionCell(row: number, column: number, size: number, version: number): boolean {
  if (row === 6 || column === 6) return true
  if ((row < 9 && (column < 9 || column >= size - 8)) || (row >= size - 8 && column < 9)) return true
  if (version >= 7 && ((row < 6 && column >= size - 11) || (column < 6 && row >= size - 11))) return true
  const centers = ALIGNMENT[version]
  return centers.some((r) => centers.some((c) => {
    const onFinder = (r === 6 && (c === 6 || c === size - 7)) || (r === size - 7 && c === 6)
    return !onFinder && Math.abs(row - r) <= 2 && Math.abs(column - c) <= 2
  }))
}

export function readQr(image: Bitmap): string {
  const modules = readModules(image)
  const size = modules.length
  const version = (size - 17) / 4
  const format = [0, 1, 2, 3, 4].map((column) => Number(modules[8][column]) ^ [1, 0, 1, 0, 1][column])
  if (format[0] !== 0 || format[1] !== 0) throw new Error('誤り訂正の強さが M ではありません')
  const mask = MASKS[format[2] * 4 + format[3] * 2 + format[4]]
  const bits: number[] = []
  let up = true
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right -= 1
    for (let step = 0; step < size; step += 1) {
      const row = up ? size - 1 - step : step
      for (const column of [right, right - 1]) {
        if (!isFunctionCell(row, column, size, version)) bits.push(Number(modules[row][column] !== mask(row, column)))
      }
    }
    up = !up
  }
  const byte = (source: number[], at: number, length: number) => source.slice(at, at + length).reduce((sum, bit) => sum * 2 + bit, 0)
  const [firstCount, firstLength, secondCount, secondLength] = BLOCKS_M[version]
  const lengths = [...Array<number>(firstCount).fill(firstLength), ...Array<number>(secondCount).fill(secondLength)]
  const blocks: number[][] = lengths.map(() => [])
  let position = 0
  for (let index = 0; index < Math.max(...lengths); index += 1) {
    lengths.forEach((length, block) => { if (index < length) { blocks[block].push(byte(bits, position, 8)); position += 8 } })
  }
  const data = blocks.flat().flatMap((value) => [7, 6, 5, 4, 3, 2, 1, 0].map((shift) => (value >> shift) & 1))
  // 文字の種類ごとの区切り（英数字と、そのままの文字）を順に読む。
  const alphanumeric = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:'
  let at = 0
  let text = ''
  const take = (length: number) => { const value = byte(data, at, length); at += length; return value }
  for (let mode = take(4); mode !== 0 && at < data.length; mode = take(4)) {
    if (mode === 4) {
      const bytes = Array.from({ length: take(version < 10 ? 8 : 16) }, () => take(8))
      text += new TextDecoder().decode(new Uint8Array(bytes))
    } else if (mode === 2) {
      for (let rest = take(version < 10 ? 9 : 11); rest > 0; rest -= 2) {
        const pair = take(rest > 1 ? 11 : 6)
        text += rest > 1 ? alphanumeric[Math.floor(pair / 45)] + alphanumeric[pair % 45] : alphanumeric[pair]
      }
    } else if (mode === 1) {
      for (let rest = take(version < 10 ? 10 : 12); rest > 0; rest -= 3) {
        text += String(take(rest > 2 ? 10 : rest > 1 ? 7 : 4)).padStart(Math.min(rest, 3), '0')
      }
    } else throw new Error(`読めない文字の種類です（${mode}）`)
  }
  return text
}
