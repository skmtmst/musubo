// 飲食店の席予約（Workerが配る本物のbundle）を手元の人工APIだけで開き、時刻の札・コースのカード・下の帯の寸法を実ブラウザで測る。
// 先にworkerをbuildし、serve-out.mjsでdist/clientを配る。外部ネットワークは遮断する。
// 人工の店：12/12（土）・17:00〜22:00の15分刻み21枠・12/16（水）定休日・長い名前のコース3件（写真あり2・なし1）＋席のみ。
import { spawn } from 'node:child_process';
import { chromium } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const port = Number(process.env.RESTAURANT_LAYOUT_PORT ?? 4326);
const base = process.argv[2] ?? `http://127.0.0.1:${port}`;
const out = process.argv[3] ?? process.env.RESTAURANT_LAYOUT_OUT ?? '/tmp/restaurant-seat-layout';
const shots = process.env.RESTAURANT_LAYOUT_SHOTS === '1';
const server = process.argv[2] ? null : spawn(process.execPath, ['apps/web/scripts/v8-guard/serve-out.mjs', 'apps/worker/dist/client', String(port)], { stdio: ['ignore', 'pipe', 'pipe'] });
if (server) {
  process.once('exit', () => server.kill());
  await new Promise((accept, reject) => {
    const timeout = setTimeout(() => reject(new Error('手元の配備用画面サーバーが起動しません')), 10000);
    server.stdout.once('data', () => { clearTimeout(timeout); accept(); });
    server.once('error', (error) => { clearTimeout(timeout); reject(error); });
    server.once('exit', (code) => { clearTimeout(timeout); reject(new Error(`画面サーバー終了 ${code}`)); });
  });
}
mkdirSync(out, { recursive: true });

const NOW = Date.parse('2026-12-12T00:00:00Z');
const HOLIDAY = '2026-12-16';
const TIMES = Array.from({ length: 21 }, (_, i) => {
  const minutes = 17 * 60 + i * 15;
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
});
const PHOTO = process.env.RESTAURANT_LAYOUT_PHOTO
  ? `data:image/jpeg;base64,${readFileSync(process.env.RESTAURANT_LAYOUT_PHOTO).toString('base64')}`
  : `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="112" height="112"><rect width="112" height="112" fill="#e8dcc6"/><circle cx="56" cy="58" r="36" fill="#fff"/><ellipse cx="54" cy="60" rx="20" ry="11" fill="#8a4b2f"/></svg>')}`;
const COURSES = [
  { id: 'c-wine', name: '【1Hワイン飲み放題付】選べる生パスタのディナーコース（前菜・パスタ・デザート）', durationMinutes: 120, price: 4800, allergens: [], photoUrl: PHOTO },
  { id: 'c-casual', name: '【2H飲み放題付】見本おすすめカジュアルコース 全6品', durationMinutes: 120, price: 5500, allergens: [], photoUrl: null },
  { id: 'c-standard', name: '【2H飲み放題付】見本オススメスタンダードコース 全8品', durationMinutes: 150, price: 6600, allergens: [], photoUrl: PHOTO },
];
function day(date, courseId) {
  if (date === HOLIDAY) return { slots: [], unavailableReason: 'regular_closed' };
  const minutes = COURSES.find((c) => c.id === courseId)?.durationMinutes ?? 120;
  return { slots: TIMES.map((hm) => {
    const startsAt = new Date(`${date}T${hm}:00+09:00`).toISOString();
    return { startsAt, endsAt: new Date(Date.parse(startsAt) + minutes * 60000).toISOString(), available: true, remainingTables: 4, seatTypes: ['table'] };
  }) };
}

/** 画面の中で測る。枠＝border box、見た目＝枠線（外へ出る分）と影まで、押せる範囲＝透明な ::after まで。 */
function inspect() {
  const box = (r) => ({ x: r.left, y: r.top, r: r.right, b: r.bottom });
  const rect = (el) => box(el.getBoundingClientRect());
  const visual = (el) => {
    const cs = getComputedStyle(el), r = rect(el);
    const outline = cs.outlineStyle !== 'none' ? Math.max(0, parseFloat(cs.outlineWidth) + (parseFloat(cs.outlineOffset) || 0)) : 0;
    let left = outline, top = outline, right = outline, bottom = outline;
    for (const shadow of cs.boxShadow === 'none' ? [] : cs.boxShadow.split(/,(?![^(]*\))/)) {
      if (/inset/.test(shadow)) continue;
      const [x = 0, y = 0, blur = 0, spread = 0] = shadow.replace(/rgba?\([^)]*\)/, '').trim().split(/\s+/).map(parseFloat).filter((n) => !Number.isNaN(n));
      left = Math.max(left, blur + spread - x); right = Math.max(right, blur + spread + x);
      top = Math.max(top, blur + spread - y); bottom = Math.max(bottom, blur + spread + y);
    }
    return { x: r.x - left, y: r.y - top, r: r.r + right, b: r.b + bottom };
  };
  const hit = (el) => {
    const after = getComputedStyle(el, '::after'), r = rect(el);
    if (after.content === 'none' || after.position !== 'absolute') return r;
    const w = parseFloat(after.width), h = parseFloat(after.height), cx = (r.x + r.r) / 2, cy = (r.y + r.b) / 2;
    return { x: Math.min(r.x, cx - w / 2), y: Math.min(r.y, cy - h / 2), r: Math.max(r.r, cx + w / 2), b: Math.max(r.b, cy + h / 2) };
  };
  const overlap = (a, b) => Math.max(0, Math.min(a.r, b.r) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.b, b.b) - Math.max(a.y, b.y));
  const clipped = (el, v) => {
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (cs.overflowX === 'visible' && cs.overflowY === 'visible' && cs.clipPath === 'none') continue;
      const r = rect(p);
      if (v.x < r.x - 0.5 || v.r > r.r + 0.5 || v.y < r.y - 0.5 || v.b > r.b + 0.5) return `${p.tagName.toLowerCase()}.${String(p.className).slice(0, 40)}`;
    }
    return null;
  };
  const label = (el) => (el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 30);
  return { box, rect, visual, hit, overlap, clipped, label };
}

function measurePick() {
  const { rect, visual, hit, overlap, clipped, label } = window.__inspect();
  const faults0 = [];
  const group = document.querySelector('[role="radiogroup"][aria-label="時刻"]');
  const pills = [...group.querySelectorAll('button')];
  const step = group.closest('.liff-step');
  const g = rect(group);
  // 列＝段の中身を包む枠（左右の余白を含む）。見た目と押せる範囲はこの中に収め、どの親にも切られないこと。
  const column = rect(step.parentElement);
  const parent = rect(group.parentElement);
  if (g.x < parent.x - 0.5 || g.r > parent.r + 0.5) faults0.push('時刻の並びが親の枠から出る');
  const neighbours = [...step.querySelectorAll('button, p, h2, section, [role=status]')]
    .filter((el) => !group.contains(el) && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden');
  const faults = [...faults0];
  pills.forEach((pill, i) => {
    const r = rect(pill), v = visual(pill), h = hit(pill);
    if (r.x < g.x - 0.5 || r.r > g.r + 0.5 || r.y < g.y - 0.5 || r.b > g.b + 0.5) faults.push(`時刻の札が並びの外 ${label(pill)}`);
    if (v.x < 0 || v.r > innerWidth) faults.push(`時刻の札が画面の外 ${label(pill)}`);
    if (v.x < column.x - 0.5 || v.r > column.r + 0.5 || h.x < column.x - 0.5 || h.r > column.r + 0.5) faults.push(`時刻の札の見た目か押せる範囲が列の外へ出る ${label(pill)}`);
    const clip = clipped(pill, v);
    if (clip) faults.push(`時刻の札の見た目が親で切れる ${label(pill)} ← ${clip}`);
    pills.slice(i + 1).forEach((other) => {
      if (overlap(v, visual(other)) > 0.25) faults.push(`時刻の札どうしが重なる ${label(pill)} × ${label(other)}`);
      if (overlap(h, hit(other)) > 0.25) faults.push(`時刻の札の押せる範囲が重なる ${label(pill)} × ${label(other)}`);
    });
    for (const n of neighbours) {
      if (n.contains(pill)) continue;
      if (overlap(v, rect(n)) > 0.25) faults.push(`時刻の札が周りと重なる ${label(pill)} × ${label(n)}`);
      if (n.tagName === 'BUTTON' && overlap(h, hit(n)) > 0.25) faults.push(`時刻の札と周りの押せる範囲が重なる ${label(pill)} × ${label(n)}`);
    }
  });
  // 承認された形：内側4列・全部同じ大きさ・高さ44以上（押せる範囲＝見た目）・選んだ札は主の緑で塗る・注は下に間を空ける。
  const rows = new Map();
  for (const pill of pills) { const y = Math.round(rect(pill).y); rows.set(y, [...(rows.get(y) ?? []), pill]); }
  const rowSizes = [...rows.values()].map((row) => row.length);
  if (rowSizes.slice(0, -1).some((n) => n !== 4) || rowSizes[rowSizes.length - 1] > 4) faults.push(`時刻の札が4列でない ${rowSizes.join('/')}`);
  const sizes = new Set(pills.map((p) => { const r = rect(p); return `${Math.round(r.r - r.x)}x${Math.round(r.b - r.y)}`; }));
  if (sizes.size !== 1) faults.push(`時刻の札の大きさがそろわない ${[...sizes].join(' / ')}`);
  if (pills.some((p) => rect(p).b - rect(p).y < 44 - 0.5)) faults.push(`時刻の札の高さが押せる大きさ(44)より低い ${Math.round(rect(pills[0]).b - rect(pills[0]).y)}`);
  const chosen = pills.find((p) => p.getAttribute('aria-checked') === 'true');
  const probe = document.createElement('span');
  probe.style.background = 'var(--color-liff-primary)';
  group.parentElement.append(probe);
  const primary = getComputedStyle(probe).backgroundColor;
  probe.remove();
  if (!chosen) faults.push('選んだ時刻が無い');
  else if (getComputedStyle(chosen).backgroundColor !== primary) faults.push(`選んだ時刻が主の緑で塗られていない ${getComputedStyle(chosen).backgroundColor}≠${primary}`);
  // 承認された日付：横に流せる帯。6日が全部見え、7日目は途中まで見えて続きが分かる（選んだ日は見える所にあり主の緑で塗る・全部同じ大きさ・押せる範囲が隣と重ならない）。
  const strip = step.querySelector('[role="radiogroup"][aria-label="日にち"]');
  const stripDays = strip ? [...strip.querySelectorAll('button')] : [];
  if (stripDays.length < 8) faults.push(`日にちの帯に続きの日が無い ${stripDays.length}`);
  else {
    const window_ = rect(strip), whole = (d) => rect(d).x >= window_.x - 0.5 && rect(d).r <= window_.r + 0.5;
    const shown = stripDays.filter(whole).length, cut = stripDays.filter((d) => !whole(d) && rect(d).x < window_.r - 8 && rect(d).r > window_.x + 8).length;
    if (shown !== 6 || cut !== 1) faults.push(`日にちの帯が「6日と、途中まで見える1日」でない ${shown}+${cut}`);
    if (strip.scrollWidth <= strip.clientWidth || getComputedStyle(strip).overflowX !== 'auto') faults.push('日にちの帯を横に流せない');
    const daySizes = new Set(stripDays.map((d) => { const r = rect(d); return `${Math.round(r.r - r.x)}x${Math.round(r.b - r.y)}`; }));
    if (daySizes.size !== 1) faults.push(`日にちの帯の大きさがそろわない ${[...daySizes].join(' / ')}`);
    const chosenDay = stripDays.find((d) => d.getAttribute('aria-checked') === 'true');
    if (!chosenDay) faults.push('帯に選んだ日が無い');
    else if (!whole(chosenDay)) faults.push('選んだ日が帯の見える所に無い');
    else if (getComputedStyle(chosenDay).backgroundColor !== primary) faults.push(`帯の選んだ日が主の緑で塗られていない ${getComputedStyle(chosenDay).backgroundColor}`);
    stripDays.forEach((d, i) => stripDays.slice(i + 1).forEach((other) => { if (overlap(hit(d), hit(other)) > 0.25) faults.push(`帯の日の押せる範囲が重なる ${label(d)} × ${label(other)}`); }));
    const closedDay = stripDays.find((d) => /定休日/.test(d.getAttribute('aria-label') ?? ''));
    if (!closedDay?.disabled) faults.push('定休日が帯で押せる');
  }
  const note = [...step.querySelectorAll('p')].find((p) => /のため選べません/.test(p.textContent ?? ''));
  if (note) {
    const lastPaint = Math.max(...pills.map((p) => Math.max(visual(p).b, hit(p).b)));
    if (rect(note).y - lastPaint < 8 - 0.5) faults.push(`休みの注と時刻の札の間が狭い ${Math.round(rect(note).y - lastPaint)}px`);
  }
  const cs = getComputedStyle(pills[0]), gs = getComputedStyle(group);
  const describe = (el) => { if (!el) return null; const c = getComputedStyle(el), r = rect(el); return { tag: el.tagName.toLowerCase(), display: c.display, position: c.position, margin: c.margin, height: c.height, lineHeight: c.lineHeight, box: r }; };
  const dateButton = step.querySelector('button[aria-label="日にちを選ぶ"]');
  const context = { dateButton: describe(dateButton), dateButtonParent: describe(dateButton?.parentElement), dateInput: describe(step.querySelector('input[type="date"]')), group: describe(group), gapAboveGroup: dateButton ? Math.round((g.y - rect(dateButton).b) * 10) / 10 : null };
  return { count: pills.length, rowSizes, context, primary, chosenBackground: chosen ? getComputedStyle(chosen).backgroundColor : null, rows: new Set(pills.map((p) => Math.round(rect(p).y))).size, group: g, gap: [gs.rowGap, gs.columnGap],
    pill: { width: rect(pills[0]).r - rect(pills[0]).x, height: rect(pills[0]).b - rect(pills[0]).y, padding: [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft], minHeight: cs.minHeight, borderRadius: cs.borderTopLeftRadius, border: cs.borderTopWidth, boxSizing: cs.boxSizing, outline: `${cs.outlineStyle} ${cs.outlineWidth} ${cs.outlineOffset}`, boxShadow: cs.boxShadow, fontSize: cs.fontSize, margin: cs.margin },
    faults: [...new Set(faults)] };
}

function measureCards() {
  const { rect, visual, label } = window.__inspect();
  const list = document.querySelector('ul[aria-label="コース"]');
  return [...list.querySelectorAll(':scope > li button[aria-pressed]')].map((card) => {
    const cs = getComputedStyle(card), r = rect(card), v = visual(card), name = card.querySelector('[data-choice-name]') ?? card.querySelector('span span');
    const media = card.querySelector('[data-choice-media]'), meta = card.querySelector('[data-choice-meta]'), mark = card.querySelector('[data-choice-indicator]');
    const nameBox = rect(name);
    const lines = (() => { const range = document.createRange(); range.selectNodeContents(name); return new Set([...range.getClientRects()].filter((r) => r.width > 0 && r.bottom > nameBox.y + 1 && r.top < nameBox.b - 1).map((r) => Math.round(r.top))).size; })();
    const lineHeight = parseFloat(getComputedStyle(name).lineHeight) || 0;
    const ms = mark ? getComputedStyle(mark) : null;
    const markBox = mark ? rect(mark) : null;
    const round = (() => {
      if (!mark || !ms) return null;
      const w = markBox.r - markBox.x, h = markBox.b - markBox.y, radius = ms.borderTopLeftRadius;
      const px = radius.endsWith('%') ? (parseFloat(radius) / 100) * Math.min(w, h) : parseFloat(radius);
      return { w, h, radius, circle: Math.abs(w - h) < 0.5 && px >= Math.min(w, h) / 2 - 0.5 };
    })();
    return { name: label(name), fullName: name.textContent.trim(), title: name.title, truncated: name.scrollWidth > name.clientWidth + 0.5 || name.scrollHeight > name.clientHeight + 0.5, pressed: card.getAttribute('aria-pressed'), photo: !!card.querySelector('img'),
      lines, nameHeight: nameBox.b - nameBox.y, lineHeight, clamped: name.scrollHeight > name.clientHeight + 0.5, media: media ? { ...rect(media), text: media.textContent.trim(), img: !!media.querySelector('img') || media.tagName === 'IMG' } : null, meta: meta?.textContent.trim() ?? null,
      indicator: mark ? { ...markBox, look: `${ms.borderTopWidth} ${ms.borderTopColor} ${ms.backgroundImage} ${ms.backgroundColor}`, round } : null, nameRight: rect(name).r,
      x: r.x, y: r.y, width: r.r - r.x, height: r.b - r.y, radius: cs.borderTopLeftRadius, padding: [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft].join(' '),
      outside: { left: r.x - v.x, top: r.y - v.y, right: v.r - r.r, bottom: v.b - r.b }, outline: `${cs.outlineWidth} ${cs.outlineOffset}` };
  });
}

function cardFaults(a, b) {
  const faults = [];
  const same = (key, list) => new Set(list.map((c) => typeof c[key] === 'number' ? Math.round(c[key] * 2) / 2 : c[key])).size === 1;
  for (const [state, list] of [['席のみを選んだ時', a], ['写真のコースを選んだ時', b]]) {
    for (const key of ['height', 'width', 'x', 'radius', 'padding']) if (!same(key, list)) faults.push(`${state}：カードの${key}がそろわない ${list.map((c) => `${c.name.slice(0, 8)}=${c[key]}`).join(' / ')}`);
    // 影は選んでいないカードだけに付く（選択の合図）。枠線が枠の外へ出る分だけを比べる。
    const ring = list.map((c) => Math.max(0, parseFloat(c.outline) + (parseFloat(c.outline.split(' ')[1]) || 0)));
    if (new Set(ring).size !== 1) faults.push(`${state}：選んだカードの枠線だけ外へ出る ${list.map((c, i) => `${c.name.slice(0, 8)}=${ring[i]}px`).join(' / ')}`);
    for (const c of list) if (c.truncated && c.title !== c.fullName) faults.push(`${state}：省略した名前の全文が無い ${c.name}`);
  }
  // 承認された形：左の写真の箱（無ければ「写真なし」）が全カード同じ大きさ・名前の表示は2行まで・「120分・3,500円」の行・右の丸（選んだ物だけ形が変わる）。
  for (const [state, list] of [['席のみを選んだ時', a], ['写真のコースを選んだ時', b]]) {
    if (list.some((c) => !c.media)) faults.push(`${state}：写真の箱が無いカードがある ${list.filter((c) => !c.media).map((c) => c.name.slice(0, 8)).join(' / ')}`);
    else {
      if (new Set(list.map((c) => `${Math.round(c.media.r - c.media.x)}x${Math.round(c.media.b - c.media.y)}`)).size !== 1) faults.push(`${state}：写真の箱の大きさがそろわない`);
      for (const c of list) if (!c.photo && c.media.text !== '写真なし') faults.push(`${state}：写真の無いカードに「写真なし」の箱が無い ${c.name.slice(0, 8)}`);
    }
    for (const c of list) {
      if (c.lines > 2) faults.push(`${state}：名前が2行を超える ${c.name.slice(0, 8)}=${c.lines}行`);
      if (!c.meta || !/^\d+分(・[\d,]+円（税込・1名）)?$/.test(c.meta)) faults.push(`${state}：時間と金額の行が「120分・3,500円（税込・1名）」の形でない ${c.name.slice(0, 8)}=${c.meta}`);
      if (!c.indicator) faults.push(`${state}：右の丸が無い ${c.name.slice(0, 8)}`);
      else {
        if (c.indicator.x < c.nameRight) faults.push(`${state}：丸が名前の右にない ${c.name.slice(0, 8)}`);
        if (!c.indicator.round?.circle) faults.push(`${state}：右の印が丸でない ${c.name.slice(0, 8)}=${JSON.stringify(c.indicator.round)}`);
      }
    }
    const looks = list.filter((c) => c.indicator).map((c) => `${c.pressed}:${c.indicator.look}`);
    const selectedLooks = new Set(looks.filter((l) => l.startsWith('true:'))), otherLooks = new Set(looks.filter((l) => l.startsWith('false:')).map((l) => l.slice(6)));
    if (selectedLooks.size && [...selectedLooks].some((l) => otherLooks.has(l.slice(5)))) faults.push(`${state}：選んだカードの丸が選んでいない丸と同じ形`);
  }
  for (const card of a) {
    const other = b.find((c) => c.name === card.name);
    if (!other) { faults.push(`選ぶ前後で ${card.name.slice(0, 8)} のカードが無くなった`); continue; }
    for (const key of ['x', 'width', 'height']) if (Math.abs(card[key] - other[key]) > 0.5) faults.push(`選んだ・選ばないで ${card.name.slice(0, 8)} の${key}が変わる ${card[key]}→${other[key]}`);
  }
  return faults;
}

function bottomClear() {
  window.scrollTo(0, document.documentElement.scrollHeight);
  const bar = document.querySelector('[data-liff-bottom-bar]').getBoundingClientRect();
  const step = document.querySelector('.liff-step');
  const items = [...step.querySelectorAll('button, p, li, h2, a, [role=radiogroup]')].filter((el) => el.getClientRects().length);
  const last = Math.max(...items.map((el) => el.getBoundingClientRect().bottom));
  return { barTop: bar.top, last, covered: last > bar.top + 0.5, pageWidth: document.documentElement.scrollWidth };
}

const browser = await chromium.launch();
const results = [];
const failures = [];
try {
  // 390＝よくある幅、330・306＝見本の外枠とその中の画面（狭い幅での崩れを見る）。撮影では外枠用に 390×798 も撮る。
  for (const viewport of [{ width: 390, height: 844 }, { width: 330, height: 690 }, { width: 306, height: 626 }, ...(shots ? [{ width: 390, height: 798 }] : [])]) {
    const page = await browser.newPage({ viewport, deviceScaleFactor: 2, reducedMotion: 'reduce', locale: 'ja-JP' });
    const errors = [], unexpected = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const startedAt = Date.now();
    await page.clock.install({ time: new Date(NOW) });
    await page.addInitScript(() => {
      window.liff = { init: async () => {}, isLoggedIn: () => true, getProfile: async () => ({ userId: 'fixture', displayName: '人工会員' }), getIDToken: () => 'fixture-token', getAccessToken: () => 'fixture-access', getDecodedIDToken: () => ({ sub: 'fixture' }), getFriendship: async () => ({ friendFlag: true }), isInClient: () => true, closeWindow: () => {} };
    });
    await page.addInitScript(`window.__inspect = ${inspect.toString()};`);
    await page.route('**/*', async (route) => {
      const req = route.request(), url = new URL(req.url());
      if (url.protocol === 'data:') return route.continue();
      if (url.origin !== base) return route.abort();
      if (!url.pathname.startsWith('/api/')) return route.continue();
      let data;
      if (url.pathname === '/api/liff/config') data = { success: true, data: { accountName: '見本 ビストロ', botBasicId: '@fixture', accountId: 'fixture-account', customerLook: { preset: 'line' } } };
      else if (req.method() === 'GET' && url.pathname === '/api/liff/booking/settings') data = {
        success: true, liff_date_view: 'list', booking_window_days: 60,
        liff_show_full_slots: true, liff_waitlist_enabled: true,
        liff_theme: 'line', shop_primary_color: null, shop_background_color: null, shop_heading_font: 'default',
        approval_mode: 'automatic', cancel_deadline_minutes_before: 120,
      };
      else if (url.pathname === '/api/liff/customer-look') data = { success: true, data: { settings: { liff_theme: 'line' } } };
      else if (url.pathname === '/api/liff/link') data = { success: true, data: { userId: 'friend-fixture' } };
      else if (url.pathname === '/api/uuid') data = { success: true, data: { uuid: 'fixture-uuid' } };
      else if (url.pathname === '/api/liff/restaurant/link/tok') data = { success: true, data: { id: 'st', name: '見本 ビストロ 本店', timezone: 'Asia/Tokyo' } };
      else if (url.pathname === '/api/liff/restaurant/courses') data = { success: true, timezone: 'Asia/Tokyo', data: COURSES };
      else if (url.pathname === '/api/liff/restaurant/referrals') data = { success: true, data: [] };
      else if (url.pathname === '/api/liff/restaurant/availability/week') {
        const dates = (url.searchParams.get('dates') ?? '').split(',');
        data = { success: true, data: dates.map((date) => ({ storeId: 'st', date, guestCount: Number(url.searchParams.get('guestCount') ?? 2), cancelDeadlineMinutesBefore: 120, cutoffMinutesBefore: 60, ...day(date, url.searchParams.get('courseId')) })) };
      }
      else if (url.pathname === '/api/liff/restaurant/availability') {
        const date = url.searchParams.get('date');
        data = { success: true, data: { storeId: 'st', date, guestCount: Number(url.searchParams.get('guestCount') ?? 2), cancelDeadlineMinutesBefore: 120, cutoffMinutesBefore: 60, ...day(date, url.searchParams.get('courseId')) } };
      } else if (url.pathname === '/api/liff/restaurant/holds' && req.method() === 'POST') {
        const body = JSON.parse(req.postData() ?? '{}');
        const minutes = COURSES.find((c) => c.id === body.courseId)?.durationMinutes ?? 120;
        // 仮押さえの期限は人工の時計の今＋10分（確認の段が偽の期限切れにならないように）。
        data = { success: true, data: { id: 'hold-1', storeId: 'st', startsAt: body.startsAt, endsAt: new Date(Date.parse(body.startsAt) + minutes * 60000).toISOString(), guestCount: body.guestCount, status: 'pending', version: 1,
          holdExpiresAt: new Date(NOW + (Date.now() - startedAt) + 600000).toISOString(), note: null, customerPhone: null, seatType: 'table', courseId: body.courseId ?? null, courseName: COURSES.find((c) => c.id === body.courseId)?.name ?? null } };
      } else { unexpected.push(`${req.method()} ${url.pathname}`); return route.fulfill({ status: 500, json: { error: 'unexpected artificial API' } }); }
      return route.fulfill({ json: data });
    });
    const tag = `${viewport.width}x${viewport.height}`;
    const shoot = (name) => page.screenshot({ path: join(out, `${tag}-${name}.png`), mask: [page.locator('#seat-name'), page.locator('header p[title]')], maskColor: '#111214' });
    const settle = async () => { await page.evaluate(() => document.fonts.ready); await page.locator('.liff-step').evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished))); };
    await page.goto(`${base}/?liffId=fixture&page=restaurant&token=tok`);
    await page.getByRole('heading', { name: '何名さまですか？' }).waitFor({ timeout: 20000 });
    // 人数は未選択で開く。人数を選ぶまで日にちと時刻は出ない。
    await page.getByText('人数を選ぶと、空いている日が出ます').waitFor();
    const timesBeforeGuests = await page.getByRole('radiogroup', { name: '時刻' }).count();
    await page.getByRole('button', { name: '人数を増やす' }).click();
    await page.getByRole('button', { name: '人数を増やす' }).click();
    await page.getByText('2名', { exact: true }).waitFor();
    await page.getByRole('radio', { name: '19:00 空きあり' }).click();
    await page.getByText('12/16（水）は定休日のため選べません').waitFor();
    await settle();
    if (shots) await shoot('1-datetime');
    const pick = await page.evaluate(measurePick);
    if (shots && viewport.width !== 390 || shots && viewport.height === 844) {
      await page.getByText('12/16（水）は定休日のため選べません').scrollIntoViewIfNeeded();
      await shoot('1-datetime-note');
    }
    const pickBottom = await page.evaluate(bottomClear);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.getByRole('button', { name: 'この時刻で進む' }).click();
    await page.getByRole('heading', { name: 'コースを選んでください' }).waitFor();
    await settle();
    const seatOnly = await page.evaluate(measureCards);
    if (shots) await shoot('2-course-seat-only');
    await page.getByRole('button', { name: /選べる生パスタ/ }).click();
    await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.getAttribute('aria-label') === 'このコースで進む' && !b.disabled));
    await settle();
    const photoCourse = await page.evaluate(measureCards);
    if (shots) await shoot('2-course-photo');
    const courseBottom = await page.evaluate(bottomClear);
    if (shots && viewport.height !== 798) await shoot('2-course-bottom');
    await page.evaluate(() => window.scrollTo(0, 0));
    const dropdown = await page.locator('[aria-expanded]').count();
    await page.getByRole('button', { name: 'このコースで進む' }).click();
    await page.getByRole('heading', { name: '内容を確かめてください' }).waitFor();
    await settle();
    const confirmText = await page.getByRole('timer').textContent();
    if (shots) await shoot('3-confirm');
    // アレルギーの窓：この入口は全体のCSSの初期化を読まないので、選択肢のまとまりに標準の線・余白が残らないかを測る。
    await page.getByRole('button', { name: /アレルギー/ }).click();
    const allergyGroup = page.getByRole('group', { name: 'アレルギー' });
    await allergyGroup.waitFor();
    const allergyEdge = await allergyGroup.evaluate((el) => { const c = getComputedStyle(el); return ['borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'marginLeft', 'marginRight'].filter((k) => parseFloat(c[k]) !== 0).map((k) => `${k}=${c[k]}`); });
    if (shots) await shoot('4-allergy');
    const faults = [...pick.faults, ...cardFaults(seatOnly, photoCourse)];
    if (timesBeforeGuests) faults.push('人数を選ぶ前に時刻が出ている');
    if (pick.count !== 21) faults.push(`時刻の札の数が21でない ${pick.count}`);
    if (seatOnly.length !== 4 || photoCourse.length !== 4) faults.push(`コースのカードの数が4でない ${seatOnly.length}/${photoCourse.length}`);
    if (pickBottom.covered) faults.push(`日時の段の最後の行が下の帯に隠れる ${pickBottom.last}>${pickBottom.barTop}`);
    if (courseBottom.covered) faults.push(`コースの段の最後の行が下の帯に隠れる ${courseBottom.last}>${courseBottom.barTop}`);
    if (pickBottom.pageWidth > viewport.width || courseBottom.pageWidth > viewport.width) faults.push('横はみ出し');
    if (allergyEdge.length) faults.push(`アレルギーの選択肢のまわりに標準の線・余白が残る ${allergyEdge.join(' ')}`);
    if (dropdown) faults.push('コースのプルダウンが残っている');
    if (!/お取りしています/.test(confirmText ?? '')) faults.push(`確認の段の残り時間が出ない ${confirmText}`);
    if (errors.length || unexpected.length) faults.push(`画面のエラー・想定外の通信 ${JSON.stringify({ errors, unexpected })}`);
    results.push({ viewport: tag, pick, seatOnly, photoCourse, pickBottom, courseBottom, faults });
    failures.push(...faults.map((f) => `${tag}: ${f}`));
    await page.close();
  }
} finally {
  await browser.close();
  server?.kill();
  writeFileSync(join(out, 'results.json'), JSON.stringify(results, null, 2));
}
if (failures.length) {
  console.error(failures.join('\n'));
  process.exit(1);
}
console.log(`席予約の寸法：時刻の札21・コースのカード4・下の帯 すべて合格（${results.map((r) => r.viewport).join('・')}）`);
