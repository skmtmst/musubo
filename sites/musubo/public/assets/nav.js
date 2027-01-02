// 上のメニュー（全ページ）と、トップの場面から場面への移動。1回のスクロールで、次の項目に止まる。
// 通信・保存はしない。
(() => {
  const T = () => {
    const t = document.getElementById("track");
    return t && t.offsetHeight ? t : null;
  };
  const calm = matchMedia("(prefers-reduced-motion: reduce)").matches,
    END = 1.13;
  // 止まる所：はじめ・お困りごと3つ・あと一本・つなぐ・業種6つ・届ける/知る/話す/つながる・投稿/口コミ/つくる・統括・おわり
  const STOPS = [
    0,
    0.15,
    0.1975,
    0.245,
    0.307,
    0.382,
    0.452,
    0.464,
    0.476,
    0.488,
    0.5,
    0.512,
    0.626,
    0.659,
    0.692,
    0.714,
    0.787,
    0.824,
    0.868,
    0.965,
    END,
  ];
  // 画面の高さは、上の帯（アドレス）が出入りしても変わらない値で測る
  const H = () => document.getElementById("stage")?.clientHeight || innerHeight;
  // 指で動かす端末では、旅のあいだページ自体は動かさず、場面だけを進める。
  // ページが動くと、スマホのブラウザは上下の帯を出し入れし、そのたびに画面が揺れて止まる。
  const pin = !calm && !!T() && matchMedia("(hover: none) and (pointer: coarse)").matches;
  const max = (t) => (pin ? H() * 18.2 : t.offsetHeight - H()),
    now = () => performance.now();
  let held = 0; // 場面だけを進める時の、いまの場所（0〜1。画面の向きが変わってもずれない）
  const y = () => (!pin || !T() ? scrollY : scrollY > 0 ? max(T()) + scrollY : held * max(T()));
  const move = (top) => {
    if (!pin) return scrollTo({ top, behavior: "instant" });
    held = Math.max(0, Math.min(1, top / max(T())));
    if (scrollY > 0) scrollTo({ top: 0, behavior: "instant" });
    document.dispatchEvent(new CustomEvent("journey"));
  };
  // 旅の中にいる間は、戻った時の場所の復元を自分で行う。下の文を読んでいる時は、ブラウザに任せる
  const keep = () => {
    const way = scrollY > 0 ? "auto" : "manual";
    if (history.scrollRestoration !== way) history.scrollRestoration = way;
  };
  window.__journey = { y, max: () => (T() ? max(T()) : 0), move }; // 3Dの側（home3d/app.js）が場所を読む
  if (pin) {
    document.documentElement.classList.add("pin");
    // 戻る・再読み込みでは、見ていた場面から始める
    if (performance.getEntriesByType("navigation")[0]?.type !== "navigate")
      held = (history.state?.journey ?? 0) / END;
  }
  // 見ている場面を履歴に残す。ページ内のリンクへ移ったあと、戻るで同じ場面へ帰る
  const note = (x) => {
    history.replaceState({ ...history.state, journey: x }, "");
    keep();
  };
  let run = 0,
    rolling = false,
    busy = null,
    doneAt = 0,
    rest = null;
  const roll = (v) => {
    if (v === rolling) return;
    rolling = v;
    document.dispatchEvent(new CustomEvent("jump", { detail: v }));
  };
  const stop = () => {
    run++;
    busy = null;
    roll(false);
    goal(null);
  };
  // 行き先。文と看板は、着く前に行き先の物へ替わる
  const goal = (x) => document.dispatchEvent(new CustomEvent("goal", { detail: x }));
  // v：指を離した時の速さ（px/ms）
  function go(x, { ball, ms, v } = {}) {
    const t = T();
    if (!t) return;
    const at = () => (x / END) * max(t),
      from = Math.min(y(), max(t)),
      me = ++run,
      dist = Math.abs(at() - from);
    rest = x;
    if (calm) return move(at());
    const len = ms || (ball ? Math.min(2200, 700 + dist * 0.5) : Math.min(1600, 500 + dist * 0.5)),
      t0 = now(),
      m0 = v === undefined ? 0 : Math.max(1.6, Math.min(2.8, (v * len) / (at() - from || 1)));
    busy = { x, t0, ball };
    if (ball) roll(true);
    goal(x);
    const f = (n) => {
      if (me !== run) return;
      const u = Math.min(1, Math.max(0, (n - t0) / len)),
        k = u * u * (3 - 2 * u) + m0 * u * (1 - u) * (1 - u); // 指で動かした時は、その勢いのまま流れて止まる
      move(from + (at() - from) * k);
      if (u < 1) requestAnimationFrame(f);
      else {
        busy = null;
        doneAt = now();
        roll(false);
        goal(null);
        if (pin) note(x);
      }
    };
    requestAnimationFrame(f);
  }
  // 動かさずに、その場面へ移る
  const land = (x) => {
    stop();
    rest = x;
    move((x / END) * max(T()));
  };
  if (pin) {
    if (scrollY === 0 && !location.hash && history.state?.journey === undefined) note(0);
    addEventListener("popstate", (e) => {
      // 下の文を見ていた所へは、ブラウザが戻す
      if (T() && history.scrollRestoration === "manual" && e.state?.journey !== undefined) land(e.state.journey);
    });
  }
  // 3Dを使わない表示では、その業種・機能の文へ移る。下層ページには行き先が無いので、リンクのまま進む
  function showText(x, from) {
    const id = `go-${x}`,
      el = document.getElementById(id);
    if (!el) return false;
    if (location.hash !== `#${id}`) location.hash = id; // 戻るボタンで、元の場所へ戻れる
    el.scrollIntoView({ behavior: "instant" });
    (from && el.contains(from) ? from : el).focus({ preventScroll: true });
    return true;
  }
  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-go]");
    if (!b && busy && e.target.closest('a[href*="#"]')) stop(); // 移動の途中でも、選んだリンクへ進む
    if (!b || e.metaKey || e.ctrlKey) return;
    if (!T()) {
      if (showText(b.dataset.go, b)) e.preventDefault();
      return;
    }
    e.preventDefault();
    go(+b.dataset.go, { ball: !!b.closest(".hmenu,.hsp") });
  });
  {
    // ほかのページのメニューから来た時
    let m = location.hash.match(/^#go-([\d.]+)$/),
      n = 0;
    const w = () => {
      if (!m) return;
      if (window.__ready)
        setTimeout(() => {
          if (!m) return;
          history.replaceState(null, "", "/");
          go(+m[1], { ball: true });
          m = null;
        }, 500);
      else if (n++ < 200) setTimeout(w, 100);
    };
    w();
    // 3Dを使わない表示に切りかわった時：向かっていた業種・機能があれば、その文へ移る
    document.addEventListener("plain", () => {
      const x = busy ? busy.x : m && performance.getEntriesByType("navigation")[0]?.type === "navigate" ? m[1] : null;
      m = tp = null;
      stop();
      if (x === null || !showText(x)) return;
      // 書体や絵の読み込みで行がずれても、自分で動かすまでは同じ文を見せる
      const at = scrollY;
      if (document.readyState !== "complete")
        addEventListener("load", () => Math.abs(scrollY - at) < 2 && showText(x), { once: true });
    });
    // 3Dのファイルを読みこめなかった時も、文は読めるようにする
    document.querySelector('script[src$="/home3d.js"]')?.addEventListener("error", () => {
      document.body.classList.add("nogl");
      document.getElementById("loading").hidden = true;
      document.dispatchEvent(new CustomEvent("plain"));
    });
  }
  // ---------- 1回のスクロールで、次の項目へ ----------
  const where = () => (busy ? busy.x : (y() / max(T())) * END);
  function step(dir) {
    // 進めたら true。いちばん下からさらに下は、ふつうのスクロールに任せる
    const x = where(),
      to = dir > 0 ? STOPS.find((s) => s > x + 0.008) : STOPS.findLast((s) => s < x - 0.008);
    if (to === undefined) return false;
    go(to, { ms: Math.min(1700, 640 + Math.abs(to - x) * 6500) });
    return true;
  }
  // 読み込みの幕が出ている間の動きは、場面にもページにも渡さない。渡すと、幕が開いた時に旅を通りすぎている。
  // 幕の上で始まった指は、幕が開いた後も離すまでここに届く
  const curtain = T() && document.getElementById("loading");
  ["touchmove", "wheel"].forEach((k) =>
    curtain?.addEventListener(
      k,
      (e) => {
        if (e.ctrlKey || e.touches?.length > 1) return; // 拡大は止めない
        if (e.cancelable) e.preventDefault();
        e.stopPropagation();
      },
      { passive: false },
    ),
  );
  const SCROLL_KEYS = [" ", "PageDown", "PageUp", "ArrowDown", "ArrowUp", "Home", "End"];
  addEventListener(
    "keydown",
    (e) => {
      if (!T() || !curtain || curtain.hidden || curtain.classList.contains("done")) return;
      if (!SCROLL_KEYS.includes(e.key) || e.target.closest?.("dialog,input,textarea,select,button,summary")) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    },
    true,
  );
  const inTrack = (e) =>
    T() && !calm && y() <= max(T()) + 1 && !e.target.closest?.(".hsp,.hm-p,dialog,input,textarea,select");
  let lt = 0,
    ld = 0,
    free = false;
  addEventListener(
    "wheel",
    (e) => {
      if (e.ctrlKey || !T() || calm) return;
      const d = Math.abs(e.deltaY) * (e.deltaMode ? 30 : 1),
        dir = Math.sign(e.deltaY),
        n = now(),
        at = e.timeStamp || n,
        fresh = at - lt > 180 || (d > 20 && d > ld * 1.5 + 8);
      lt = at;
      ld = d;
      if (y() > max(T()) + 1) {
        // 下の文を読んでいる時は自由。上へ戻って旅に入る所で、いったん止める
        if (dir < 0 && y() - d < max(T())) {
          e.preventDefault();
          move(max(T()));
          doneAt = n;
          free = false;
        } else free = true;
        return;
      }
      if (!inTrack(e) || !dir) return;
      if (free && dir > 0 && !fresh) return;
      free = false;
      if (busy?.ball) return e.preventDefault();
      const again = busy ? fresh && n - busy.t0 > 350 : fresh ? n - doneAt > 80 : n - doneAt > 550 && d > 15; // 手を離したあとの余韻では進めない
      if (!again || d < 2) return e.preventDefault();
      if (step(dir)) e.preventDefault();
      else if (dir > 0) free = true;
    },
    { passive: false },
  );
  // 指の動きを横取りするのは、旅の上だけ。下の文では何も待たせず、端末のなめらかな動きに任せる
  let tp = null,
    finger = false,
    byTouch = false;
  addEventListener(
    "touchstart",
    () => {
      finger = byTouch = true;
    },
    { passive: true },
  );
  const lift = (e) => {
    if (!e.touches.length) {
      finger = false;
      wall(false);
    }
  };
  addEventListener("touchend", lift, { passive: true });
  addEventListener(
    "touchcancel",
    (e) => {
      release();
      lift(e);
    },
    { passive: true },
  );
  addEventListener(
    "wheel",
    () => {
      byTouch = false;
    },
    { passive: true },
  );
  const zone = document.querySelectorAll("#track,#stage,#say,#hint,#scrim,.copy,header,.preview-note"),
    onZone = (k, f, o) => zone.forEach((el) => el.addEventListener(k, f, o));
  // 指に付いてくる。大きく動かすほど重くなり、となりの項目より手前で止まる
  const follow = (d, start) => {
    const m = max(T()),
      x = (start / m) * END,
      to = d > 0 ? STOPS.find((s) => s > x + 0.008) : STOPS.findLast((s) => s < x - 0.008),
      limit = to === undefined ? 40 : Math.min(200, (Math.abs(to - x) / END) * m * 0.6);
    return limit * Math.tanh((d * 0.9) / limit);
  };
  onZone(
    "touchstart",
    (e) => {
      tp =
        e.touches.length === 1 && inTrack(e)
          ? { y: e.touches[0].clientY, from: y(), t: now(), d: 0, log: [[now(), 0]], out: false, was: busy }
          : null;
    },
    { passive: true },
  );
  onZone(
    "touchmove",
    (e) => {
      if (!tp || e.touches.length > 1) {
        tp = null;
        return;
      }
      const d = tp.y - e.touches[0].clientY;
      tp.d = d;
      const n = now();
      tp.log.push([n, follow(d, tp.from)]);
      while (tp.log.length > 2 && n - tp.log[0][0] > 90) tp.log.shift();
      if (tp.was?.ball) return e.cancelable && e.preventDefault();
      if (tp.out || (d > 0 && tp.from >= max(T()) - 12)) {
        tp.out = true;
        return;
      } // いちばん下から先は、ふつうに流れる
      if (e.cancelable) e.preventDefault();
      if (Math.abs(d) > 6 && !tp.was) {
        run++;
        busy = null;
        goal(null);
        move(Math.max(0, Math.min(max(T()), tp.from + follow(d, tp.from))));
      } // 指に少しだけ付いてくる
    },
    { passive: false },
  );
  const release = () => {
    const p = tp;
    tp = null;
    if (!p || p.out || p.was?.ball || Math.abs(p.d) <= 6) return;
    const x = p.was ? p.was.x : (p.from / max(T())) * END,
      dir = Math.sign(p.d);
    const to =
      Math.abs(p.d) < 28 ? x : dir > 0 ? STOPS.find((s) => s > x + 0.008) : STOPS.findLast((s) => s < x - 0.008);
    const a = p.log[0],
      z = p.log.at(-1),
      v = now() - z[0] < 90 && z[0] > a[0] ? (z[1] - a[1]) / (z[0] - a[0]) : 0;
    go(to ?? x, { ms: 620, v });
  };
  onZone("touchend", release);
  addEventListener("keydown", (e) => {
    const plainKey = !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey;
    if (pin && T() && e.key === "Home" && plainKey && !e.target.closest?.("dialog,input,textarea,select")) {
      e.preventDefault();
      land(0);
      note(0);
      return;
    }
    if (!inTrack(e) || e.metaKey || e.ctrlKey || e.altKey) return;
    const dir =
      { ArrowDown: 1, PageDown: 1, ArrowUp: -1, PageUp: -1 }[e.key] ||
      (e.key === " " && !e.target.closest("button,a,summary") ? (e.shiftKey ? -1 : 1) : 0);
    if (!dir) {
      if (e.key === "Home" || e.key === "End") stop();
      return;
    }
    if (busy ? now() - busy.t0 < 350 || busy.ball : false) return e.preventDefault();
    if (step(dir)) e.preventDefault();
  });
  addEventListener("resize", () => {
    if (
      T() &&
      !busy &&
      !tp &&
      rest !== null &&
      y() <= max(T()) + 1 &&
      Math.abs((y() / max(T())) * END - rest) < 0.2
    )
      move((rest / END) * max(T()));
  });
  // 下の文から流れて入ってきた時や、右のバーを動かした時も、いちばん近い項目で止まる
  // 下の文から勢いよく戻ってきた時は、旅の「おわり」でぴたりと止める（勢いのまま何場面も飛ばさない）
  let idle = 0,
    py = y(),
    below = false,
    walled = false,
    wt = 0;
  function wall(v) {
    clearTimeout(wt);
    if (!walled && !v) return;
    if (v) {
      walled = true;
      document.documentElement.style.overflowY = "hidden";
      move(max(T()));
      py = max(T());
      rest = END;
    }
    if (!finger)
      wt = setTimeout(() => {
        walled = false;
        document.documentElement.style.overflowY = "";
      }, 140); // 勢いが消えるまで
  }
  addEventListener(
    "scroll",
    () => {
      if (pin && T()) {
        if (scrollY > 0 && !busy) held = 1; // 下の文を読んでいる。上へ戻ると「おわり」に着く
        keep();
        return;
      }
      const m = T() && max(T());
      py = y();
      if (walled) {
        if (Math.abs(py - m) > 1) wall(true);
        return;
      }
      if (m && !calm && !busy && !tp && byTouch && below && py < m - 1) {
        below = false;
        return wall(true);
      }
      if (py > m + 1) below = true;
      else if (py < m - 1) below = false;
      clearTimeout(idle);
      idle = setTimeout(() => {
        if (busy || tp || calm || !T() || y() >= max(T()) - 1) return;
        const x = where(),
          to = STOPS.reduce((a, b) => (Math.abs(b - x) < Math.abs(a - x) ? b : a));
        if (Math.abs(to - x) > 0.002) go(to, { ms: 520 });
      }, 170);
    },
    { passive: true },
  );
  // ---------- 上のメニュー ----------
  const menus = [...document.querySelectorAll(".hm")],
    phoneMenu = document.querySelector(".hsp");
  const setOpen = (menu, on) => {
    menu.classList.toggle("open", on);
    menu.firstElementChild.setAttribute("aria-expanded", String(on));
  };
  const closeMenus = (keep) =>
    menus.forEach((menu) => {
      if (menu !== keep && menu.classList.contains("open")) setOpen(menu, false);
    });
  const openMenu = (menu, on) => {
    closeMenus(menu);
    setOpen(menu, on);
  };
  menus.forEach((menu) => {
    let timer;
    menu.addEventListener("pointerenter", (e) => {
      if (e.pointerType === "mouse") {
        clearTimeout(timer);
        openMenu(menu, true);
      }
    });
    menu.addEventListener("pointerleave", (e) => {
      if (e.pointerType === "mouse") timer = setTimeout(() => setOpen(menu, false), 180); // 隣へ移った時に、隣まで閉じない
    });
    // マウスは乗せた時に開いているので、押しても閉じない。指とキーボードは、押すたびに開け閉めする
    menu.firstElementChild.addEventListener("click", (e) =>
      openMenu(menu, e.detail && matchMedia("(hover:hover)").matches ? true : !menu.classList.contains("open")),
    );
    menu.addEventListener("focusout", (e) => {
      if (!menu.contains(e.relatedTarget)) setOpen(menu, false);
    });
  });
  document.addEventListener("click", (e) => {
    if (!e.target.closest(".hm")) closeMenus();
    if (e.target.closest(".hmenu a,.hsp a")) {
      closeMenus();
      phoneMenu.open = false;
      if (document.activeElement.closest(".hmenu,.hsp")) document.activeElement.blur(); // 移った先の焦点は外さない
    } else if (phoneMenu.open && !e.target.closest(".hsp")) phoneMenu.open = false;
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    closeMenus();
    if (phoneMenu.open) {
      phoneMenu.open = false;
      phoneMenu.firstElementChild.focus();
    }
  });
})();
