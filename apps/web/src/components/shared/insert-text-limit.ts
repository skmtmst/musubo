/** 札を途中で切らず、呼出し元と同じ数え方で入力上限を守る。未指定は従来の文字数。 */
export function clipInsertText(value: string, max: number, count?: (value: string) => number): string {
  if (!count) return value.slice(0, Math.max(0, max))
  if (count(value) <= max) return value
  let length = 0, end = 0
  for (const part of value.matchAll(/\{\{[^{}\n]+\}\}|[\s\S]/gu)) {
    const size = count(part[0])
    if (length + size > max) break
    length += size
    end = part.index + part[0].length
  }
  return value.slice(0, end)
}
