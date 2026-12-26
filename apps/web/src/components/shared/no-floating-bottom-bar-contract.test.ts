import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

/**
 * 画面の下に浮く配置（position: sticky/fixed + bottom / inset / inset-block-end）を許可する例外一覧。
 * 例外は「窓（Dialog）・右の欄（Drawer）」「受信箱の入力欄（composer）」
 * 「まとめて選んだときの一括バー」「はじめの設定ガイドの重ね表示の帯」
 * 「スマホ専用画面（/m）」「通知トースト」「右下の案内役（むすぼん）」に限る。
 *
 * セレクタは前方一致や部分一致ではなく完全一致で照合し、
 * 例外ファイルの中に別の浮く帯を足しても必ず検出する。
 */
const ALLOWED_CSS_BOTTOM_FLOAT: Record<string, { selectors: readonly string[]; reason: string }> = {
  // まとめて選んだときの一括バー（4ファイル）
  'components/shared/bulk-bar.module.css': {
    selectors: ['.bar'],
    reason: 'まとめて選んだときの一括バー（共通 BulkBar）',
  },
  'app/reminders/list-v8.module.css': {
    selectors: ['.bulkRow'],
    reason: 'まとめて選んだときの一括バー（リマインダ一覧 .bulkRow）',
  },
  'v8/scenarios/list.module.css': {
    selectors: ['.bulkRow'],
    reason: 'まとめて選んだときの一括バー（シナリオ一覧 .bulkRow）',
  },
  'v8/auto-replies/list.module.css': {
    selectors: ['.bulkRow'],
    reason: 'まとめて選んだときの一括バー（自動応答一覧 .bulkRow）',
  },
  // 窓・右の欄（Drawer）の外枠位置指定
  'components/shared/detail-panel.module.css': {
    selectors: ['.panel'],
    reason: '右の欄（DetailPanel / Drawer）の外枠の固定配置',
  },
  'v8/affiliates/affiliate-drawer.module.css': {
    selectors: ['.drawer'],
    reason: '右の欄（紹介者 Drawer）の外枠の固定配置',
  },
  'components/templates/page-templates.module.css': {
    selectors: [':global(:root) .inboxSummaryPane:not([data-wide])'],
    reason: '受信箱の狭い幅で右欄を重ねるオーバーレイ（.inboxSummaryPane）',
  },
  // はじめの設定ガイドの重ね表示（吹き出しが出ない手順の白い小カード・完了通知・スマホ簡易表示）。黒い帯は A03 で廃止
  'v8/onboarding/guide-overlay.module.css': {
    selectors: ['.note', '.completed', '.stack'],
    reason: 'はじめの設定ガイドの重ね表示（吹き出しが出ない手順の操作・完了通知・スマホ簡易表示）',
  },
  // スマホ専用 /m の返信入力欄・下部タブ
  'components/templates/mobile-frame.module.css': {
    selectors: ['.footer', '.tabs'],
    reason: 'スマホ専用画面（/m）の返信入力欄（.footer）と下部メニュータブ（.tabs）',
  },
  // 右下の自動消去トースト通知
  'components/shared/toast.module.css': {
    selectors: ['.host', 'html:root .host'],
    reason: '保存完了などを知らせる右下の自動消去トースト通知',
  },
  // 右下の案内役（むすぼん）。押す物の上には乗らず、場所が無い時は右はしへ引っこむ
  'v8/musubot/musubot.module.css': {
    selectors: ['.host'],
    reason: '使い方を聞く右下の案内役（むすぼん）の置き場所',
  },
}

interface TsxException {
  /** 許可する特定の要素・スニペットを厳密に照合する条件。ファイル丸ごと許可にはしない。 */
  match: (snippet: string) => boolean
  maxCount: number
  reason: string
}

const ALLOWED_TSX_BOTTOM_FLOAT: Record<string, readonly TsxException[]> = {
  // 窓（Dialog）の中の下のボタンの帯
  'components/accounts/account-edit-modal.tsx': [{
    match: (snippet) =>
      snippet.includes('sticky bottom-0 -mx-4 flex justify-center gap-2 border-t border-divider-soft bg-canvas'),
    maxCount: 1,
    reason: '窓（role="dialog"）の中の下の保存・キャンセル帯',
  }],
  // 右の欄（Drawer）の中の下の操作帯
  'app/booking/bookings/ledger-screen.tsx': [{
    match: (snippet) =>
      snippet.includes('border-hairline sticky bottom-0 z-10 flex items-center justify-between gap-4 border-t bg-canvas px-6 py-3'),
    maxCount: 1,
    reason: '右の欄（予約の詳細パネル BookingDetailPanel）の中の下の操作帯',
  }],
  // 受信箱の入力欄（composer）
  'components/support/email-thread.tsx': [{
    match: (snippet) =>
      snippet.includes('data-inbox-v4="composer"') && snippet.includes('sticky bottom-0 border-t border-hairline bg-canvas'),
    maxCount: 1,
    reason: '受信箱の返信入力欄（data-inbox-v4="composer"）',
  }],
}

function* walkSourceFiles(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      yield* walkSourceFiles(full)
    } else if (/\.(css|tsx|ts)$/.test(entry.name) && !entry.name.includes('.test.') && !entry.name.includes('.spec.')) {
      yield full
    }
  }
}

function stripCssComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '')
}

function stripTsComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1')
}

function normalizeSelector(selector: string): string {
  return selector.trim().replace(/\s+/g, ' ')
}

/** セレクタ一覧を括弧内のカンマを壊さずに分割する。 */
function splitSelectors(selectorList: string): string[] {
  const parts: string[] = []
  let depth = 0
  let current = ''
  for (let i = 0; i < selectorList.length; i += 1) {
    const ch = selectorList[i]
    if (ch === '(' || ch === '[') depth += 1
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1)
    if (ch === ',' && depth === 0) {
      const normalized = normalizeSelector(current)
      if (normalized) parts.push(normalized)
      current = ''
    } else {
      current += ch
    }
  }
  const normalized = normalizeSelector(current)
  if (normalized) parts.push(normalized)
  return parts
}

/**
 * セレクタの末尾の要素（右端の複合セレクタ）からクラス・ID等の主対象キーを取り出す。
 * 例: ":root .bar" → ".bar"、"[data-guide-table-complete] .bar" → ".bar"、".bar .saveFooter" → ".saveFooter"
 */
function subjectKeysOf(selector: string): string[] {
  let depth = 0
  let lastBreak = -1
  for (let i = 0; i < selector.length; i += 1) {
    const ch = selector[i]
    if (ch === '(' || ch === '[') depth += 1
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1)
    else if (depth === 0 && (ch === ' ' || ch === '>' || ch === '+' || ch === '~')) lastBreak = i
  }
  const tail = selector.slice(lastBreak + 1).replace(/::?[\w-]+(?:\([^)]*\))?/g, '')
  const tokens = tail.match(/[.#][A-Za-z0-9_-]+|\[[^\]]+\]/g) ?? []
  return tokens.length > 0 ? [...new Set(tokens)] : [selector]
}

interface ParsedRule {
  selectors: string[]
  declarations: Array<{ prop: string; value: string }>
}

/** @media / @layer / @supports を含むネスト構造をたどって宣言ブロックだけを抽出する。 */
function parseCssRules(css: string): ParsedRule[] {
  const cleaned = stripCssComments(css)
  const rules: ParsedRule[] = []

  const walk = (input: string) => {
    let i = 0
    while (i < input.length) {
      while (i < input.length && /[\s;]/.test(input[i])) i += 1
      if (i >= input.length) break
      const start = i
      while (i < input.length && input[i] !== '{' && input[i] !== ';') i += 1
      if (i >= input.length) break
      if (input[i] === ';') {
        i += 1
        continue
      }
      const header = input.slice(start, i).trim()
      let depth = 1
      const bodyStart = i + 1
      i += 1
      while (i < input.length && depth > 0) {
        if (input[i] === '{') depth += 1
        else if (input[i] === '}') depth -= 1
        i += 1
      }
      const body = input.slice(bodyStart, i - 1)
      if (header.startsWith('@')) {
        if (/^@(media|layer|supports|container|scope|document)\b/i.test(header)) {
          walk(body)
        }
        continue
      }
      const declarations: Array<{ prop: string; value: string }> = []
      for (const rawDecl of body.split(';')) {
        const colon = rawDecl.indexOf(':')
        if (colon === -1) continue
        const prop = rawDecl.slice(0, colon).trim().toLowerCase()
        const value = rawDecl.slice(colon + 1).trim().replace(/\s*!important\s*$/i, '').trim()
        if (prop && value) declarations.push({ prop, value })
      }
      const selectors = splitSelectors(header)
      if (selectors.length > 0 && declarations.length > 0) {
        rules.push({ selectors, declarations })
      }
    }
  }

  walk(cleaned)
  return rules
}

function isKeywordAuto(value: string): boolean {
  return /^(auto|initial|unset|revert)$/i.test(value.trim())
}

function isZeroLength(value: string): boolean {
  return /^0(?:px|rem|em|%|vh|vw|dvh|svh|lvh)?$/i.test(value.trim())
}

function splitCssValueTokens(value: string): string[] {
  const tokens: string[] = []
  let depth = 0
  let current = ''
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]
    if (ch === '(') depth += 1
    else if (ch === ')') depth = Math.max(0, depth - 1)
    if (/\s/.test(ch) && depth === 0) {
      if (current) {
        tokens.push(current)
        current = ''
      }
    } else {
      current += ch
    }
  }
  if (current) tokens.push(current)
  return tokens
}

/**
 * 宣言が画面の下端基準の配置（bottom / inset-block-end / inset-block / inset）を持つか判定する。
 * 全面暗幕・全高サイドバーの `inset: 0` / `inset: 0 auto 0 0` / `inset: 0 0 0 auto` は対象外にする。
 */
function bottomAnchorFromDecl(prop: string, value: string): string | null {
  if (prop === 'bottom' || prop === 'inset-block-end') {
    return isKeywordAuto(value) ? null : `${prop}: ${value}`
  }
  if (prop === 'inset-block') {
    const tokens = splitCssValueTokens(value)
    if (tokens.length === 0) return null
    const startVal = tokens[0]
    const endVal = tokens[1] ?? tokens[0]
    if (isKeywordAuto(endVal)) return null
    if (isZeroLength(startVal) && isZeroLength(endVal)) return null
    return `${prop}: ${value}`
  }
  if (prop === 'inset') {
    const tokens = splitCssValueTokens(value)
    if (tokens.length === 0) return null
    const topVal = tokens[0]
    const bottomVal = tokens.length >= 3 ? tokens[2] : tokens[0]
    if (isKeywordAuto(bottomVal)) return null
    // 全面オーバーレイ・全高引き出し（top: 0 かつ bottom: 0）は下の帯ではない
    if (isZeroLength(topVal) && isZeroLength(bottomVal)) return null
    return `${prop}: ${value}`
  }
  return null
}

/**
 * CSS 内で position: sticky/fixed と下端指定（bottom / inset / inset-block / inset-block-end）の
 * 組み合わせを検出する。同じルール内だけでなく、同じファイル内で別ルールに分けて書いた場合も拾う。
 */
function findCssBottomFloats(css: string): Array<{ selector: string; summary: string }> {
  const rules = parseCssRules(css)
  const floatingPositionByExact = new Map<string, string>()
  const floatingPositionBySubject = new Map<string, string>()

  for (const rule of rules) {
    const posDecl = rule.declarations.find((d) => d.prop === 'position' && /^(sticky|fixed)$/i.test(d.value))
    if (!posDecl) continue
    for (const selector of rule.selectors) {
      floatingPositionByExact.set(selector, posDecl.value.toLowerCase())
      for (const subject of subjectKeysOf(selector)) {
        floatingPositionBySubject.set(subject, posDecl.value.toLowerCase())
      }
    }
  }

  const hits: Array<{ selector: string; summary: string }> = []
  const seen = new Set<string>()

  for (const rule of rules) {
    const bottomDecls = rule.declarations
      .map((d) => bottomAnchorFromDecl(d.prop, d.value))
      .filter((v): v is string => v !== null)
    if (bottomDecls.length === 0) continue

    const posInSameRule = rule.declarations.find((d) => d.prop === 'position' && /^(sticky|fixed)$/i.test(d.value))
    for (const selector of rule.selectors) {
      const position =
        posInSameRule?.value.toLowerCase() ??
        floatingPositionByExact.get(selector) ??
        subjectKeysOf(selector).map((key) => floatingPositionBySubject.get(key)).find(Boolean)
      if (!position) continue
      const summary = `${selector} { position: ${position}; ${bottomDecls.join('; ')} }`
      const dedupeKey = `${selector}::${bottomDecls.join(';')}`
      if (seen.has(dedupeKey)) continue
      seen.add(dedupeKey)
      hits.push({ selector, summary })
    }
  }

  return hits
}

function lineNumberAt(source: string, index: number): number {
  let line = 1
  for (let i = 0; i < index; i += 1) {
    if (source[i] === '\n') line += 1
  }
  return line
}

function extractBalanced(source: string, openIndex: number, openChar: string, closeChar: string): { content: string; endIndex: number } | null {
  if (source[openIndex] !== openChar) return null
  let depth = 0
  let quote: string | null = null
  for (let i = openIndex; i < source.length; i += 1) {
    const ch = source[i]
    if (quote) {
      if (ch === '\\') {
        i += 1
        continue
      }
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch
      continue
    }
    if (ch === openChar) depth += 1
    else if (ch === closeChar) {
      depth -= 1
      if (depth === 0) {
        return { content: source.slice(openIndex, i + 1), endIndex: i + 1 }
      }
    }
  }
  return null
}

function hasInlineBottomAnchor(styleBody: string): boolean {
  if (/\bbottom\s*:\s*(?!['"]?auto\b|undefined\b|null\b)/i.test(styleBody)) return true
  if (/\binsetBlockEnd\s*:\s*(?!['"]?auto\b|undefined\b|null\b)/i.test(styleBody)) return true
  const insetBlock = styleBody.match(/\binsetBlock\s*:\s*['"]([^'"]+)['"]/i)
  if (insetBlock && bottomAnchorFromDecl('inset-block', insetBlock[1])) return true
  const inset = styleBody.match(/\binset\s*:\s*['"]([^'"]+)['"]/i)
  if (inset && bottomAnchorFromDecl('inset', inset[1])) return true
  return false
}

/**
 * TSX/TS 内で sticky/fixed と下端指定を同時に使う箇所を複数行も含めて検出する。
 * - 複数行の className（"..." / `...` / 配列・結合式）
 * - 複数行の style={{ position: 'sticky' | 'fixed', bottom / insetBlockEnd / inset }}
 */
function findTsxBottomFloats(source: string): Array<{ line: number; snippet: string }> {
  const cleaned = stripTsComments(source)
  const hits: Array<{ line: number; snippet: string }> = []
  const seen = new Set<string>()

  // 1. className 属性（単一行・複数行）
  const classAttrRe = /\bclassName\s*=\s*/g
  for (const match of cleaned.matchAll(classAttrRe)) {
    const start = match.index ?? 0
    const valueStart = start + match[0].length
    let attrValue = ''
    if (cleaned[valueStart] === '"' || cleaned[valueStart] === "'") {
      const q = cleaned[valueStart]
      const end = cleaned.indexOf(q, valueStart + 1)
      if (end !== -1) attrValue = cleaned.slice(valueStart, end + 1)
    } else if (cleaned[valueStart] === '{') {
      const balanced = extractBalanced(cleaned, valueStart, '{', '}')
      if (balanced) attrValue = balanced.content
    }
    if (!attrValue) continue
    if (/\b(sticky|fixed)\b/.test(attrValue) && /\b(bottom|inset-b)-(?!auto\b)[\w[\]-]+/.test(attrValue)) {
      const line = lineNumberAt(cleaned, start)
      const tagStart = cleaned.lastIndexOf('<', start)
      const tagEnd = cleaned.indexOf('>', valueStart + attrValue.length)
      const rawTag = tagStart !== -1 && tagEnd !== -1 ? cleaned.slice(tagStart, tagEnd + 1) : `className=${attrValue}`
      const snippet = rawTag.replace(/\s+/g, ' ').trim()
      const key = `class:${line}:${snippet}`
      if (!seen.has(key)) {
        seen.add(key)
        hits.push({ line, snippet })
      }
    }
  }

  // 2. インライン style={{ ... }}（単一行・複数行）
  const styleAttrRe = /\bstyle\s*=\s*\{/g
  for (const match of cleaned.matchAll(styleAttrRe)) {
    const start = match.index ?? 0
    const braceStart = start + match[0].length - 1
    const balanced = extractBalanced(cleaned, braceStart, '{', '}')
    if (!balanced) continue
    const body = balanced.content
    if (/position\s*:\s*['"](sticky|fixed)['"]/.test(body) && hasInlineBottomAnchor(body)) {
      const line = lineNumberAt(cleaned, start)
      const snippet = body.replace(/\s+/g, ' ').trim()
      const key = `style:${line}:${snippet}`
      if (!seen.has(key)) {
        seen.add(key)
        hits.push({ line, snippet })
      }
    }
  }

  return hits
}

function checkCssAllowed(rel: string, hits: Array<{ selector: string; summary: string }>): string[] {
  const allowed = ALLOWED_CSS_BOTTOM_FLOAT[rel]
  const allowedSet = new Set(allowed?.selectors ?? [])
  const unexpected: string[] = []
  for (const hit of hits) {
    if (!allowedSet.has(hit.selector)) {
      unexpected.push(`${rel}: ${hit.summary}`)
    }
  }
  return unexpected
}

function checkTsxAllowed(rel: string, hits: Array<{ line: number; snippet: string }>): string[] {
  const rules = ALLOWED_TSX_BOTTOM_FLOAT[rel] ?? []
  const counts = rules.map(() => 0)
  const unexpected: string[] = []
  for (const hit of hits) {
    const idx = rules.findIndex((rule) => rule.match(hit.snippet))
    if (idx === -1) {
      unexpected.push(`${rel}: L${hit.line}: ${hit.snippet}`)
    } else {
      counts[idx] += 1
      if (counts[idx] > rules[idx].maxCount) {
        unexpected.push(`${rel}: L${hit.line}: 許可件数(${rules[idx].maxCount})を超過: ${hit.snippet}`)
      }
    }
  }
  return unexpected
}

describe('画面の下に浮く操作帯を禁止する契約', () => {
  it('共通 StickyBar（sticky-bar.module.css）に position: sticky / fixed を持たせない', () => {
    const css = stripCssComments(readFileSync(join(SRC, 'components/shared/sticky-bar.module.css'), 'utf8'))
    expect(css).not.toMatch(/position\s*:\s*(sticky|fixed)\b/)
  })

  it('ページ型（page-templates / app-shell）に viewport 固定の下部操作帯ルールを残さない', () => {
    const tplCss = stripCssComments(readFileSync(join(SRC, 'components/templates/page-templates.module.css'), 'utf8'))
    const shellCss = stripCssComments(readFileSync(join(SRC, 'components/app-shell.module.css'), 'utf8'))
    expect(tplCss).not.toContain("data-footer-placement='floating'")
    expect(tplCss).not.toMatch(/\[data-page-template='wizard'\]\[data-has-footer\]/)
    expect(tplCss).not.toMatch(/\[data-standalone\]\[data-has-footer\]\[data-frame-height='viewport'\]/)
    expect(shellCss).not.toMatch(/\[data-standalone\]\[data-has-footer\]\[data-frame-height='viewport'\]/)
  })

  it('CSS で position: sticky/fixed + bottom/inset/inset-block-end を使う箇所は明示した例外一覧に限る', () => {
    const unexpected: string[] = []
    for (const full of walkSourceFiles(SRC)) {
      if (!full.endsWith('.css')) continue
      const rel = relative(SRC, full).replace(/\\/g, '/')
      const hits = findCssBottomFloats(readFileSync(full, 'utf8'))
      unexpected.push(...checkCssAllowed(rel, hits))
    }
    expect(
      unexpected,
      '画面の下に浮く CSS が新しく見つかりました。ページ末尾（position: static）に置くか、正当な例外なら理由と正確なセレクタを書いて ALLOWED_CSS_BOTTOM_FLOAT へ登録してください',
    ).toEqual([])
  })

  it('TSX/TS で sticky/fixed + bottom/inset を使う箇所は明示した例外一覧の該当要素に限る', () => {
    const unexpected: string[] = []
    for (const full of walkSourceFiles(SRC)) {
      if (full.endsWith('.css')) continue
      const rel = relative(SRC, full).replace(/\\/g, '/')
      const hits = findTsxBottomFloats(readFileSync(full, 'utf8'))
      unexpected.push(...checkTsxAllowed(rel, hits))
    }
    expect(
      unexpected,
      '画面の下に浮く TSX/TS 要素が新しく見つかりました。ページ末尾へ置くか、正当な例外なら理由と対象要素を書いて ALLOWED_TSX_BOTTOM_FLOAT へ登録してください',
    ).toEqual([])
  })

  it('見張り自体に抜け道がない（別ルール分割・inset・inset-block-end・複数行style・例外ファイル内への新規追加をすべて検出する）', () => {
    // 1. position と bottom を別ルールに分けて書いた場合（旧 StickyBar の書き方）
    const splitCss = '.bar { position: sticky; }\n:root .bar { bottom: 12px; }'
    expect(checkCssAllowed('v8/example/screen.module.css', findCssBottomFloats(splitCss))).toHaveLength(1)

    // 2. inset-block-end / inset: auto 0 0 0 を使った場合
    const logicalCss = '.actionBar { position: fixed; inset-block-end: 0; }'
    expect(checkCssAllowed('v8/example/screen.module.css', findCssBottomFloats(logicalCss))).toHaveLength(1)
    const insetCss = '.actionBar { position: fixed; inset: auto 0 0 0; }'
    expect(checkCssAllowed('v8/example/screen.module.css', findCssBottomFloats(insetCss))).toHaveLength(1)

    // 3. 全面暗幕（inset: 0）や全高引き出し（inset: 0 0 0 auto）は誤検知しない
    const backdropCss = '.backdrop { position: fixed; inset: 0; } .drawer { position: fixed; inset: 0 0 0 auto; }'
    expect(findCssBottomFloats(backdropCss)).toEqual([])

    // 4. 例外セレクタに子孫を足した別の帯（前方一致・部分一致の抜け道）を拒否する
    const descendantInBulk = '.bar { position: sticky; bottom: 8px; } .bar .saveFooter { position: sticky; bottom: 0; }'
    expect(checkCssAllowed('components/shared/bulk-bar.module.css', findCssBottomFloats(descendantInBulk))).toHaveLength(1)
    const descendantInInbox = ':global(:root) .inboxSummaryPane:not([data-wide]) .saveFooter { position: fixed; bottom: 0; }'
    expect(checkCssAllowed('components/templates/page-templates.module.css', findCssBottomFloats(descendantInInbox))).toHaveLength(1)

    // 5. TSX の複数行 style={{ ... }} と複数行 className を検出する
    const multiLineStyle = `<div\n  style={{\n    position: 'sticky',\n    bottom: 0,\n  }}\n/>`
    expect(findTsxBottomFloats(multiLineStyle)).toHaveLength(1)
    const multiLineLogicalStyle = `<div style={{\n  position: 'fixed',\n  insetBlockEnd: '12px',\n}} />`
    expect(findTsxBottomFloats(multiLineLogicalStyle)).toHaveLength(1)
    const multiLineClass = `<div className={\`flex\n  sticky\n  bottom-0\`} />`
    expect(findTsxBottomFloats(multiLineClass)).toHaveLength(1)

    // 6. 例外ファイル（email-thread.tsx）に別の浮く帯を足した場合を拒否する
    const extraInAllowedTsx = [
      '<div data-inbox-v4="composer" className="sticky bottom-0 border-t border-hairline bg-canvas px-4 py-3" />',
      '<div className="sticky bottom-0 bg-canvas">勝手に足した保存帯</div>',
    ].join('\n')
    expect(checkTsxAllowed('components/support/email-thread.tsx', findTsxBottomFloats(extraInAllowedTsx))).toHaveLength(1)
  })
})
