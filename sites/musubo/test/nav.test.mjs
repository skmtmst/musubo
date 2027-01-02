import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { COPY, copyAt } from "../home3d/copy.js";
import { jobs, kinds } from "../src/content.mjs";
import { showPlain } from "../home3d/plain.js";
import { siteHeader } from "../src/header.mjs";

const source = await readFile(new URL("../public/assets/nav.js", import.meta.url), "utf8");
const template = await readFile(new URL("../src/home3d.html", import.meta.url), "utf8");
const STAGE = 1000;
const TRACK = 114000;
const END = 1.13;

/** nav.js を、時計と画面の高さだけを持つ小さな画面の中で動かす。 */
function screen({ track = true, calm = false, texts = [], menus = [], hash = "", arrival = "navigate", touch = false, state = null, loading = false } = {}) {
  const listeners = {};
  const curtain = {};
  const curtainEl = { hidden: !loading, classList: { contains: () => false }, addEventListener: (type, run) => { curtain[type] = run; } };
  const on = (type, run) => (listeners[type] ??= []).push(run);
  let clock = 1000;
  let frames = [];
  let focused = null;
  let moves = 0;
  const timers = [];
  const marks = [];
  const rows = Object.fromEntries(
    texts.map((at, i) => {
      const row = { contains: (el) => el === row, scrollIntoView: () => { page.scrollY = 500 * (i + 1); }, focus: () => { focused = at; } };
      return [`go-${at}`, row];
    }),
  );
  const page = {
    __ready: false,
    scrollY: 0,
    scrollTo: ({ top }) => { moves++; page.scrollY = top; },
    performance: { now: () => clock, getEntriesByType: () => [{ type: arrival }] },
    requestAnimationFrame: (run) => frames.push(run),
    matchMedia: (query) => ({ matches: query.includes("reduced-motion") ? calm : touch }),
    history: { state, replaceState: (next) => { page.history.state = next; } },
    addEventListener: on,
    location: { hash },
    setTimeout: (run, ms) => (ms === 180 ? timers.push(run) : 0), // メニューを閉じるまでの間だけ
    clearTimeout: (id) => { delete timers[id - 1]; },
    CustomEvent: class { constructor(type, init) { Object.assign(this, { type }, init); } },
    document: {
      getElementById: (id) =>
        rows[id] ?? (!track ? null : id === "track" ? { offsetHeight: TRACK } : id === "stage" ? { clientHeight: STAGE } : id === "loading" ? curtainEl : null),
      querySelectorAll: (selector) => (selector === ".hm" ? menus : selector.startsWith("#track") ? [{ addEventListener: on }] : []),
      querySelector: (selector) => (selector === ".hsp" ? { open: false } : null),
      addEventListener: on,
      dispatchEvent: () => {},
      documentElement: { classList: { add: (name) => marks.push(name) }, style: {} },
    },
  };
  page.window = page;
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
  const fire = (type, event, moving = false) => {
    let prevented = false, stopped = false;
    for (const run of listeners[type] ?? []) {
      if (stopped) break;
      run({ target: { closest: () => null }, preventDefault: () => { prevented = true; }, stopImmediatePropagation: () => { stopped = true; }, ...event });
    }
    if (!moving) settle();
    return prevented;
  };
  return {
    press: (key) => fire("keydown", { key }),
    wheel: (deltaY) => fire("wheel", { deltaY, deltaMode: 0, timeStamp: clock }),
    click: (go) => {
      const link = { dataset: { go: String(go) }, closest: () => null };
      return fire("click", { target: { closest: (selector) => (selector === "[data-go]" ? link : null) } });
    },
    /** 移動の途中で、ページ内のリンクを押す。ブラウザがその文まで動かす。 */
    jumpWhileMoving: (go, top) => {
      const link = { dataset: { go: String(go) }, closest: () => null };
      fire("click", { target: { closest: (selector) => (selector === "[data-go]" ? link : null) } }, true);
      fire("click", { target: { closest: (selector) => (selector.startsWith("a[href") ? {} : null) } }, true);
      page.scrollY = top;
      fire("scroll", {});
    },
    /** ブラウザの戻る。旅の中の記録は場所を自分で戻し、下の文の記録はブラウザが戻す。 */
    back: (entry, way = "manual") => {
      page.history.state = entry;
      page.history.scrollRestoration = way;
      fire("popstate", { state: entry });
    },
    stopTrack: () => { track = false; page.scrollY = 0; fire("plain", {}); },
    wait: () => timers.splice(0).forEach((run) => run?.()),
    focused: () => focused,
    hash: () => page.location.hash,
    swipe: (distance, end = "touchend") => {
      const at = (clientY) => ({ touches: [{ clientY }] });
      fire("touchstart", at(500));
      let held = false;
      for (let n = 1; n <= 8; n++) held = fire("touchmove", { ...at(500 - (distance * n) / 8), cancelable: true });
      fire(end, { touches: [] });
      return held;
    },
    /** 読み込みの幕の上での動き。幕が止めなければ、ページまで届く。 */
    onCurtain: (type, event) => {
      let prevented = false, passed = true;
      const sent = { cancelable: true, ...event, preventDefault: () => { prevented = true; }, stopPropagation: () => { passed = false; } };
      curtain[type]?.(sent);
      return { prevented, passed };
    },
    slide: (top) => { page.scrollY = top; fire("scroll", {}); },
    marks: () => marks,
    moves: () => moves,
    state: () => page.history.state,
    y: () => page.scrollY,
    at: () => Number(((page.__journey.y() / page.__journey.max()) * END).toFixed(4)),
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

test("指で動かす端末では、旅のあいだページを動かさずに、21か所を同じ順で行き来する", () => {
  const view = screen({ touch: true });
  assert.deepEqual(view.marks(), ["pin"]);
  const down = walk(view, () => view.swipe(200));
  assert.equal(down.length, 21);
  assert.equal(down.at(-1), END);
  assert.equal(view.swipe(200), false, "おわりから先は、端末のスクロールに任せる");
  assert.deepEqual(walk(view, () => view.swipe(-200)), [...down].reverse());
  assert.equal(view.swipe(200, "touchcancel"), true, "途中で指を取り上げられても、次の場面へ進む");
  assert.equal(view.at(), down[1]);
  assert.equal(view.moves(), 0, "ページを動かすと、ブラウザの帯が出入りして画面が揺れる");
});

test("指で動かす端末でも、下の文から戻ると「おわり」に着き、戻るボタンでは見ていた場面から始まる", () => {
  const view = screen({ touch: true });
  view.slide(800);
  assert.ok(view.at() > END);
  view.slide(0);
  assert.equal(view.at(), END);
  view.swipe(-200);
  assert.ok(view.at() < END);
  const seen = view.at();
  view.slide(800);
  view.click(jobs[0].at);
  assert.equal(view.y(), 0);
  assert.equal(view.at(), jobs[0].at);
  assert.equal(screen({ touch: true, arrival: "back_forward", state: { journey: seen } }).at(), seen);
  assert.equal(screen({ touch: true, state: { journey: seen } }).at(), 0);
});

test("指で動かす端末で、料金へのリンクから戻ると、見ていた場面へ帰る", () => {
  const view = screen({ touch: true });
  assert.equal(view.state()?.journey, 0, "動かす前に押しても、はじめへ帰れる");
  view.press("PageDown");
  const seen = view.at();
  const entry = view.state();
  view.slide(757);
  view.back(entry);
  assert.equal(view.y(), 0);
  assert.equal(view.at(), seen);
  view.press("PageDown");
  assert.ok(view.at() > seen, "帰った場面から、次へ進める");
  view.slide(757);
  view.back(entry, "auto");
  assert.equal(view.y(), 757, "下の文を見ていた記録は、ブラウザに任せる");
});

test("指で動かす端末でも、Homeキーで旅のはじめへ戻る", () => {
  const view = screen({ touch: true });
  view.press("PageDown");
  assert.equal(view.press("Home"), true);
  assert.equal(view.at(), 0);
  assert.equal(view.state().journey, 0);
  view.slide(757);
  view.press("Home");
  assert.equal(view.y(), 0);
  assert.equal(view.at(), 0);
  assert.equal(screen().press("Home"), false, "ほかの端末では、ブラウザの動きのまま");
});

test("場面の移動の途中でも、ページ内のリンクで選んだ文へ進む", () => {
  for (const touch of [true, false]) {
    const view = screen({ touch });
    const below = touch ? 757 : TRACK;
    view.jumpWhileMoving(jobs[0].at, below);
    assert.equal(view.y(), below);
  }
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

const places = [...kinds, ...jobs].map((item) => item.at);

test("3Dを使わない表示では、選んだ業種・機能の文へ、焦点と住所ごと移る", () => {
  const view = screen({ track: false, calm: true, texts: places });
  places.forEach((at, i) => {
    assert.equal(view.click(at), true);
    assert.equal(view.y(), 500 * (i + 1));
    assert.equal(view.focused(), at);
    assert.equal(view.hash().replace("#", ""), `go-${at}`);
  });
});

test("ほかのページから来た時も、3Dを使わない表示に切りかわったら、選んだ文へ移る", () => {
  const view = screen({ texts: places, hash: `#go-${places[3]}` });
  assert.equal(view.focused(), null);
  view.stopTrack();
  assert.equal(view.focused(), places[3]);
  const back = screen({ texts: places, hash: `#go-${places[3]}`, arrival: "back_forward" });
  back.stopTrack();
  assert.equal(back.focused(), null, "戻るで来た時は、ブラウザが戻した場所のままにする");
});

test("読み込みの幕が出ている間は、指・ホイール・キーで動かしても旅を通りすぎず、2本指の拡大だけは通す", () => {
  const view = screen({ touch: true });
  const one = { touches: [{ clientY: 100 }] };
  assert.deepEqual(view.onCurtain("touchmove", one), { prevented: true, passed: false });
  assert.deepEqual(view.onCurtain("wheel", { deltaY: 400 }), { prevented: true, passed: false });
  assert.deepEqual(view.onCurtain("touchmove", { touches: [{}, {}] }), { prevented: false, passed: true });
  const waiting = screen({ loading: true });
  for (const key of ["End", "PageDown", "ArrowDown", " "]) assert.equal(waiting.press(key), true, key);
  assert.equal(waiting.at(), 0);
  assert.equal(waiting.press("Tab"), false, "メニューへ進むキーは止めない");
  const opened = screen();
  opened.press("PageDown");
  assert.ok(opened.at() > 0, "幕が開いた後は、キーでも進む");
  const plain = screen({ track: false, loading: true });
  assert.equal(plain.press("End"), false);
  assert.deepEqual(plain.onCurtain("touchmove", one), { prevented: false, passed: true }, "3Dを使わない表示では止めない");
});

test("3Dが途中で止まった時は、場面ごとの見え方を消し、読んでいた文を見せて知らせる", () => {
  const part = (visibility) => {
    const values = { visibility, opacity: "0.2", transform: "translateY(60px)" };
    return { values, shown: 0, style: { ...values, removeProperty: (name) => { delete values[name]; } }, scrollIntoView() { this.shown++; } };
  };
  const parts = [part("hidden"), part("visible"), part("hidden")];
  const say = part("hidden");
  const classes = new Set();
  const loading = { hidden: false };
  const told = [];
  const root = { removeProperty: () => { delete root.overflowAnchor; } };
  globalThis.innerHeight = 800;
  globalThis.requestAnimationFrame = (run) => run();
  globalThis.document = {
    documentElement: { style: root },
    body: { classList: { contains: (name) => classes.has(name), add: (name) => classes.add(name) } },
    querySelectorAll: () => parts,
    getElementById: (id) => ({ say, loading, below: { getBoundingClientRect: () => ({ top: 9000 }) } })[id],
    dispatchEvent: (event) => told.push(event.type),
  };
  try {
    showPlain();
    showPlain();
  } finally {
    delete globalThis.document;
    delete globalThis.innerHeight;
    delete globalThis.requestAnimationFrame;
  }
  assert.ok(classes.has("nogl") && loading.hidden);
  for (const { values } of [...parts, say]) assert.deepEqual(values, {});
  assert.deepEqual(parts.map((p) => p.shown), [0, 1, 0]);
  assert.equal(root.overflowAnchor, undefined, "自動の位置合わせは元に戻す");
  assert.deepEqual(told, ["plain"]);
});

test("メニューから隣のメニューへマウスを動かすと、隣は開いたまま、前のメニューだけ閉じる", () => {
  const menu = () => {
    const names = new Set();
    const run = {};
    return {
      open: () => names.has("open"),
      mouse: (type) => run[type]({ pointerType: "mouse" }),
      addEventListener: (type, fn) => { run[type] = fn; },
      firstElementChild: { setAttribute: () => {}, addEventListener: () => {} },
      classList: { contains: (name) => names.has(name), toggle: (name, on) => { if (on) names.add(name); else names.delete(name); } },
    };
  };
  const [first, second] = [menu(), menu()];
  const view = screen({ menus: [first, second] });
  first.mouse("pointerenter");
  first.mouse("pointerleave");
  second.mouse("pointerenter");
  view.wait();
  assert.deepEqual([first.open(), second.open()], [false, true]);
  second.mouse("pointerleave");
  view.wait();
  assert.equal(second.open(), false);
});
