import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { COPY, copyAt } from "../home3d/copy.js";
import { jobs, kinds } from "../src/content.mjs";
import { siteHeader } from "../src/header.mjs";

const source = await readFile(new URL("../public/assets/nav.js", import.meta.url), "utf8");
const template = await readFile(new URL("../src/home3d.html", import.meta.url), "utf8");
const STAGE = 1000;
const TRACK = 114000;
const END = 1.13;

/** nav.js を、時計と画面の高さだけを持つ小さな画面の中で動かす。 */
function screen({ track = true, calm = false } = {}) {
  const listeners = {};
  const on = (type, run) => (listeners[type] ??= []).push(run);
  let clock = 1000;
  let frames = [];
  const page = {
    scrollY: 0,
    scrollTo: ({ top }) => { page.scrollY = top; },
    performance: { now: () => clock },
    requestAnimationFrame: (run) => frames.push(run),
    matchMedia: () => ({ matches: calm }),
    addEventListener: on,
    location: { hash: "" },
    setTimeout: () => 0,
    clearTimeout: () => {},
    CustomEvent: class { constructor(type, init) { Object.assign(this, { type }, init); } },
    document: {
      getElementById: (id) =>
        !track ? null : id === "track" ? { offsetHeight: TRACK } : id === "stage" ? { clientHeight: STAGE } : null,
      querySelectorAll: () => [],
      querySelector: (selector) => (selector === ".hsp" ? { open: false } : null),
      addEventListener: on,
      dispatchEvent: () => {},
    },
  };
  vm.runInNewContext(source, page);
  const settle = () => {
    for (let n = 0; frames.length && n < 500; n++) {
      clock += 16;
      const now = frames;
      frames = [];
      now.forEach((run) => run(clock));
    }
    clock += 1000;
  };
  const fire = (type, event) => {
    let prevented = false;
    for (const run of listeners[type] ?? [])
      run({ target: { closest: () => null }, preventDefault: () => { prevented = true; }, ...event });
    settle();
    return prevented;
  };
  return {
    press: (key) => fire("keydown", { key }),
    wheel: (deltaY) => fire("wheel", { deltaY, deltaMode: 0, timeStamp: clock }),
    click: (go) => {
      const link = { dataset: { go: String(go) }, closest: () => null };
      return fire("click", { target: { closest: (selector) => (selector === "[data-go]" ? link : null) } });
    },
    at: () => Number(((page.scrollY / (TRACK - STAGE)) * END).toFixed(4)),
  };
}

function walk(view, move) {
  const seen = [view.at()];
  for (let n = 0; n < 40; n++) {
    move();
    if (view.at() === seen.at(-1)) break;
    seen.push(view.at());
  }
  return seen;
}

test("1回のスクロールで1つずつ、21か所に止まり、同じ所を通って戻れる", () => {
  const view = screen();
  const down = walk(view, () => view.wheel(100));
  assert.equal(down.length, 21);
  assert.equal(down[0], 0);
  assert.equal(down.at(-1), END);
  assert.deepEqual(walk(view, () => view.wheel(-100)), [...down].reverse());
  assert.deepEqual(walk(view, () => view.press("ArrowDown")), down);
});

test("いちばん下から先は、ふつうのスクロールに任せる", () => {
  const view = screen();
  walk(view, () => view.press("PageDown"));
  assert.equal(view.press("PageDown"), false);
  assert.equal(view.wheel(100), false);
});

test("メニューとトップのボタンの行き先は、すべて止まる所になっている", () => {
  const view = screen();
  const stops = walk(view, () => view.press("ArrowDown"));
  const links = [...(siteHeader("https://app.example.com") + template).matchAll(/data-go="([\d.]+)"/g)].map((m) => Number(m[1]));
  const targets = new Set([...links, ...kinds.map((kind) => kind.at), ...jobs.map((job) => job.at)]);
  assert.equal(targets.size, kinds.length + jobs.length);
  for (const target of targets) {
    assert.ok(stops.includes(target), `${target} は止まる所にない`);
    assert.equal(view.click(target), true);
    assert.equal(view.at(), target);
  }
});

test("下層ページでは、メニューの行き先をトップへのリンクのまま残す", () => {
  const view = screen({ track: false });
  assert.equal(view.click(jobs[0].at), false);
  assert.match(siteHeader("https://app.example.com"), new RegExp(`href="/#go-${jobs[0].at}"`));
});

test("動きを減らす設定では、スクロールを横取りしない", () => {
  const view = screen({ calm: true });
  assert.equal(view.wheel(100), false);
  assert.equal(view.press("ArrowDown"), false);
  assert.equal(view.at(), 0);
});

test("どの止まる所でも、案内の文が1つだけ、薄くならずに読める", () => {
  const view = screen();
  const stops = walk(view, () => view.press("ArrowDown"));
  const sections = [...template.matchAll(/<section class="copy/g)].length;
  assert.equal(COPY.length, sections);
  for (const stop of stops.slice(0, -1)) {
    const shown = COPY.map((_, i) => copyAt(i, stop)).filter((copy) => copy.shown);
    assert.equal(shown.length, 1, `${stop} に出る文の数`);
    assert.ok(shown[0].on, `${stop} の文が出そろっていない`);
    assert.ok(shown[0].inn * (1 - shown[0].out) > 0.99, `${stop} の文が薄い`);
  }
});
