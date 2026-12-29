import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { build } from "../build.mjs";

test("サイトの文字が、配っている明朝の書体に全部入っている", async () => {
  const have = new Set(await readFile(new URL("../design/font-chars.txt", import.meta.url), "utf8"));
  const output = await mkdtemp(join(tmpdir(), "musubo-font-"));
  try {
    const site = await build({ production: true, output });
    for (const path of site.paths) {
      const html = await readFile(join(output, path, "index.html"), "utf8").catch(() => readFile(join(output, path), "utf8"));
      const text = html.replace(/<(script|style)[\s\S]*?<\/\1>/g, "").replace(/<[^>]*>/g, "");
      const missing = [...new Set(text)].filter((c) => c > " " && !have.has(c));
      assert.deepEqual(missing, [], `${path}: 足りない文字。design/README.md の手順で書体を作り直す`);
    }
  } finally { await rm(output, { recursive: true, force: true }); }
});
