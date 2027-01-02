import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { build } from "../build.mjs";

// 元の書体に無い印。端末の書体で出る。
const ARROWS = "←→↓";

test("サイトの文字が、配っている書体に全部入っている", async () => {
  const have = new Set(await readFile(new URL("../design/font-chars.dat", import.meta.url), "utf8"));
  const output = await mkdtemp(join(tmpdir(), "musubo-font-"));
  try {
    const site = await build({ production: true, output });
    for (const path of site.paths) {
      const html = await readFile(join(output, path, "index.html"), "utf8").catch(() => readFile(join(output, path), "utf8"));
      const text = html.replace(/<(script|style)[\s\S]*?<\/\1>/g, "").replace(/<[^>]*>/g, "");
      const missing = [...new Set(text)].filter((c) => c > " " && !have.has(c) && !ARROWS.includes(c));
      assert.deepEqual(missing, [], `${path}: 足りない文字。design/README.md の手順で書体を作り直す`);
    }
  } finally { await rm(output, { recursive: true, force: true }); }
});

test("看板の絵に書く文字が、配っている書体に全部入っている", async () => {
  const have = new Set(await readFile(new URL("../design/font-chars.dat", import.meta.url), "utf8"));
  const source = await readFile(new URL("../home3d/signs.js", import.meta.url), "utf8");
  const drawn = [...source.matchAll(/(["'`])((?:(?!\1)[^\\\n]|\\.)*)\1/g)].map((m) => m[2]).join("");
  assert.ok(/[ぁ-ん]/.test(drawn));
  assert.deepEqual([...new Set(drawn)].filter((c) => c > "\u007f" && !have.has(c)), []);
});
