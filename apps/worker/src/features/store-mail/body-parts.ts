/** メールの作りの表（BODYSTRUCTURE）から、中身を持つ部分の番号と大きさを取り出す。 */
export type BodyPart = { section: string; type: string; octets: number; single: boolean };
type Node = string | Node[];
const MAX_DEPTH = 30;

function read(source: string): Node | null {
  let at = 0;
  const next = (depth: number): Node | null => {
    while (source[at] === ' ') at += 1;
    if (source[at] === '(') {
      if (depth > MAX_DEPTH) return null;
      at += 1;
      const items: Node[] = [];
      for (;;) {
        while (source[at] === ' ') at += 1;
        if (at >= source.length) return null;
        if (source[at] === ')') { at += 1; return items; }
        const item = next(depth + 1);
        if (item === null) return null;
        items.push(item);
      }
    }
    if (source[at] === '"') {
      let text = '';
      for (at += 1; at < source.length && source[at] !== '"'; at += 1) {
        if (source[at] === '\\') at += 1;
        text += source[at] ?? '';
      }
      at += 1;
      return text;
    }
    const word = /^[^\s()"]+/.exec(source.slice(at, at + 200))?.[0];
    if (!word) return null;
    at += word.length;
    return word;
  };
  return next(0);
}

/** 転送された別のメールは、開かずに1つの部分として扱う。 */
export function bodyParts(structure: string): BodyPart[] {
  const parts: BodyPart[] = [];
  const walk = (node: Node, path: number[]): void => {
    if (!Array.isArray(node)) return;
    if (Array.isArray(node[0])) {
      for (const [index, child] of node.entries()) { if (!Array.isArray(child) || !child.length) break; walk(child, [...path, index + 1]); }
      return;
    }
    const octets = Number(node[6]);
    if (typeof node[0] !== 'string' || typeof node[1] !== 'string' || !Number.isSafeInteger(octets)) return;
    parts.push({ section: path.join('.') || '1', type: `${node[0]}/${node[1]}`.toLowerCase(), octets, single: path.length === 0 });
  };
  const root = read(structure);
  if (root) walk(root, []);
  return parts;
}
