// トップの3Dの場面：「たどると、m になる」
// スクロール＝緑の紐を引くこと。むすぼんが紐の上を進み、通った所から緑につながっていく。最後に上から見ると、道が「m」になっている。
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { makeBuddy } from "./buddy.js";
import { copyAt } from "./copy.js";
import { flat, makeInk } from "./ink.js";
import { showPlain } from "./plain.js";
import { makeSigns } from "./signs.js";
import { makeTeam } from "./team.js";

const BG = 0xf7f8f5, GREEN = 0x2f9e62, OFF = 0xc9cfcb, PALE = 0xe3e7e3;
const R = 0.62, PIVOT = 0.66, TAU = Math.PI * 2, LEG = 14, RAD = 6, ARC = Math.PI * RAD;
const B = (x, y, z = 0) => new THREE.Vector3(x, z, -y); // Blender(x,y,z) → three(x,z,-y)
const cl = (u) => Math.max(0, Math.min(1, u));
const lerp = (a, b, k) => a + (b - a) * k;
const sm = (t, a, b) => { const u = cl((t - a) / (b - a)); return u * u * (3 - 2 * u); };

// ---------- 道：2つのアーチ（∩∩＝m）を一筆でたどる ----------
const CUM = [0, LEG, LEG + ARC, 2 * LEG + ARC, 3 * LEG + ARC, 3 * LEG + 2 * ARC, 4 * LEG + 2 * ARC];
const TOTAL = CUM[6];
function pathAt(s) { // → [x, y, 進む向きdx, dy]
  s = cl(s / TOTAL) * TOTAL;
  if (s <= CUM[1]) return [0, s, 0, 1];
  if (s <= CUM[2]) { const a = Math.PI - (s - CUM[1]) / RAD; return [6 + RAD * Math.cos(a), LEG + RAD * Math.sin(a), Math.sin(a), -Math.cos(a)]; }
  if (s <= CUM[3]) return [12, LEG - (s - CUM[2]), 0, -1];
  if (s <= CUM[4]) return [12, s - CUM[3], 0, 1];
  if (s <= CUM[5]) { const a = Math.PI - (s - CUM[4]) / RAD; return [18 + RAD * Math.cos(a), LEG + RAD * Math.sin(a), Math.sin(a), -Math.cos(a)]; }
  return [24, LEG - (s - CUM[5]), 0, -1];
}
// スクロールの進み具合 p（0〜1）と、道のり s の対応。p が同じなら、いつでも同じ絵になる
const KEYS = [[0, 0], [0.06, 0], [0.22, CUM[1]], [0.31, CUM[2]], [0.41, CUM[3]], [0.445, CUM[3]], [0.6, CUM[4]], [0.68, CUM[5]], [0.77, CUM[6]], [1, CUM[6]]];
function sAt(p) {
  for (let i = 1; i < KEYS.length; i++) if (p <= KEYS[i][0]) { const [p0, s0] = KEYS[i - 1], [p1, s1] = KEYS[i]; return { s: lerp(s0, s1, cl((p - p0) / (p1 - p0))), piece: i, u: cl((p - p0) / (p1 - p0)) }; }
  return { s: TOTAL, piece: 9, u: 1 };
}
// 案内の文字が出ている範囲
// 看板のちがう店が並ぶ通り（3つ目と4つ目の場面）は、文を2つ読めるように、ほかの約2倍ゆっくり進む
const SLOW = [0.3, 0.435], EXTRA = 0.13, SPAN = 1 + EXTRA;
function pace(x) { // スクロールの位置 x（0〜SPAN）→ 旅の進み具合 p（0〜1）
  const [a, b] = SLOW;
  return x < a ? x : x < b + EXTRA ? a + ((x - a) * (b - a)) / (b - a + EXTRA) : x - EXTRA;
}

// ---------- 画面 ----------
const canvas = document.getElementById("stage");
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "high-performance" }); // 3Dが使えない端末ではここで止まり、entry.js が文だけの表示にする
let stopped = false;
const stop = () => { stopped = true; showPlain(); };
// 端末が3Dの絵を手放すことがある。すぐ戻ればそのまま続け、戻らなければ文だけの表示にする
const LOST_WAIT = 2000;
const checkLost = () => {
  if (document.hidden) document.addEventListener("visibilitychange", () => setTimeout(checkLost, LOST_WAIT), { once: true });
  else if (renderer.getContext().isContextLost()) stop();
};
canvas.addEventListener("webglcontextlost", () => setTimeout(checkLost, LOST_WAIT));
renderer.setClearColor(BG, 0);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
const scene = new THREE.Scene();
scene.fog = new THREE.Fog(BG, 22, 95);
const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 500);

scene.add(new THREE.AmbientLight(0xffffff, Math.PI * 0.8));
const sun = new THREE.DirectionalLight(0xffffff, Math.PI * 0.2);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.radius = 1;
sun.shadow.bias = -0.0004;
Object.assign(sun.shadow.camera, { left: -20, right: 20, top: 20, bottom: -20, near: 1, far: 90 });
scene.add(sun, sun.target);

const M = {
  white: flat({ color: 0xffffff, roughness: 0.35 }),
  gray: flat({ color: 0xd3dad6, roughness: 0.7 }),
  dark: flat({ color: 0x1b2220, roughness: 0.6 }),
  green: flat({ color: GREEN, roughness: 0.35 }),
  pale: flat({ color: 0xffffff, roughness: 0.8 }),
  sun: new THREE.MeshBasicMaterial({ color: 0xffd9c0, fog: false }),
};
const add = (geo, mat, pos, o = {}) => {
  const m = new THREE.Mesh(geo, mat);
  m.position.copy(pos);
  if (o.rot) m.rotation.set(...o.rot);
  if (o.scale) m.scale.set(...o.scale);
  m.castShadow = o.cast !== false;
  (o.parent || scene).add(m);
  return m;
};
const box = (w, h, d) => new THREE.BoxGeometry(w, h, d);
const cone = (r1, r2, h, seg = 32) => new THREE.CylinderGeometry(r2, r1, h, seg); // r1=下, r2=上
const Y45 = [0, Math.PI / 4, 0];

const floor = new THREE.Mesh(new THREE.PlaneGeometry(800, 800), new THREE.ShadowMaterial({ opacity: 0.16 }));
floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; scene.add(floor);

const bump0 = (d) => (Math.abs(d) < 2.1 ? 0.62 * Math.pow(Math.cos((Math.PI * d) / 4.2), 2) : 0);
const bridgeH0 = (s) => bump0(s - (CUM[1] + ARC / 2)) + bump0(s - (CUM[4] + ARC / 2));
// 紐：まだ通っていない所は淡い灰色、通った所から緑になる
const SEGS = 720;
const curve = new THREE.CatmullRomCurve3(Array.from({ length: 721 }, (_, k) => { const q = pathAt((k / 720) * TOTAL); return B(q[0], q[1], 0.035 + bridgeH0((k / 720) * TOTAL)); }));
const paleCord = add(new THREE.TubeGeometry(curve, SEGS, 0.022, 6), new THREE.MeshBasicMaterial({ color: 0xdfe4e0 }), new THREE.Vector3(), { cast: false });
const cordGeo = new THREE.TubeGeometry(curve, SEGS, 0.055, 8);
add(cordGeo, M.green, new THREE.Vector3(), { cast: false });
const PER = cordGeo.index.count / SEGS;

// ---- 部品 ----
let shopN = 0;
function trade(k) { // 看板の絵
  const s = new THREE.Shape(), t = new THREE.Shape();
  if (k === 0) { s.moveTo(-0.24, 0.12); s.lineTo(0.16, 0.12); s.lineTo(0.12, -0.2); s.lineTo(-0.2, -0.2); s.closePath(); t.absarc(0.19, -0.02, 0.1, -1.4, 1.4); t.absarc(0.19, -0.02, 0.05, 1.4, -1.4, true); return [s, t]; } // カップ
  if (k === 1) { s.absarc(0, -0.02, 0.26, Math.PI, TAU); s.closePath(); t.moveTo(-0.2, 0.08); t.lineTo(0.22, 0.3); t.lineTo(0.25, 0.26); t.lineTo(-0.17, 0.04); t.closePath(); return [s, t]; } // どんぶりと箸
  if (k === 2) { s.absarc(-0.14, -0.16, 0.1, 0, TAU); t.absarc(0.14, -0.16, 0.1, 0, TAU); const u = new THREE.Shape(); u.moveTo(-0.1, -0.08); u.lineTo(0.2, 0.3); u.lineTo(0.14, 0.3); u.lineTo(-0.16, -0.06); u.closePath(); const v = new THREE.Shape(); v.moveTo(0.1, -0.08); v.lineTo(-0.2, 0.3); v.lineTo(-0.14, 0.3); v.lineTo(0.16, -0.06); v.closePath(); return [s, t, u, v]; } // はさみ
  if (k === 3) { s.absellipse(0, 0, 0.3, 0.17, 0, TAU); return [s]; } // パン
  if (k === 4) { const out = []; for (let i = 0; i < 5; i++) { const p = new THREE.Shape(); p.absarc(0.17 * Math.cos((i * TAU) / 5 + 0.3), 0.17 * Math.sin((i * TAU) / 5 + 0.3), 0.11, 0, TAU); out.push(p); } return out; } // 花
  s.moveTo(-0.16, -0.03); s.lineTo(0.16, -0.03); s.lineTo(0.16, 0.03); s.lineTo(-0.16, 0.03); s.closePath(); // ダンベル
  const l = new THREE.Shape(), r = new THREE.Shape(); l.moveTo(-0.28, -0.16); l.lineTo(-0.16, -0.16); l.lineTo(-0.16, 0.16); l.lineTo(-0.28, 0.16); l.closePath(); r.moveTo(0.28, -0.16); r.lineTo(0.16, -0.16); r.lineTo(0.16, 0.16); r.lineTo(0.28, 0.16); r.closePath();
  return [s, l, r];
}
function shop(x, y, face, machiya) { // face: 店の正面が向く方向（+1 = 右、-1 = 左）
  const s = 0.72, g = new THREE.Group();
  g.position.copy(B(x, y, 0)); g.rotation.y = face > 0 ? Math.PI / 2 : -Math.PI / 2; scene.add(g);
  const P = (px, py, pz) => new THREE.Vector3(px, pz, -py);
  add(box(2 * s, 1.8 * s, 1.6 * s), M.white, P(0, 0, 0.9 * s), { parent: g });
  add(box(2.24 * s, 0.18 * s, 1.84 * s), M.white, P(0, 0, 1.9 * s), { parent: g });
  if (machiya) add(cone(1.6 * s, 0.9 * s, 0.4 * s, 4), M.dark, P(0, 0, 2.2 * s), { rot: Y45, parent: g });
  else add(box(1.44 * s, 0.4 * s, 0.1 * s), M.white, P(0, -0.84 * s, 2.3 * s), { parent: g });
  const mat = flat({ color: OFF, roughness: 0.5 });
  const win = flat({ color: 0x4b5351, roughness: 0.5 });
  const kind = shopN++ % 6;
  add(box(0.54 * s, 1.0 * s, 0.06 * s), M.dark, P(-0.35 * s, -0.8 * s, 0.52 * s), { parent: g, cast: false });
  add(box(0.66 * s, 0.56 * s, 0.06 * s), win, P(0.42 * s, -0.8 * s, 0.85 * s), { parent: g, cast: false });
  if (kind % 2 === 0) { // 2階のある店
    add(box(1.5 * s, 0.9 * s, 1.2 * s), M.white, P(0, 0.1 * s, (machiya ? 2.0 : 2.45) * s), { parent: g });
    add(box(0.9 * s, 0.34 * s, 0.05 * s), win, P(0, -0.51 * s, (machiya ? 2.1 : 2.5) * s), { parent: g, cast: false });
    if (machiya) add(cone(1.25 * s, 0.7 * s, 0.34 * s, 4), M.dark, P(0, 0.1 * s, 2.62 * s), { rot: Y45, parent: g });
  }
  // ひさし：つながると、しま模様が緑になる
  for (let i = 0; i < 5; i++) add(box(0.4 * s, 0.05 * s, 0.62 * s), i % 2 ? M.white : mat, P((-0.8 + 0.4 * i) * s, -1.08 * s, 1.4 * s), { rot: [0.38, 0, 0], parent: g });
  // 丸い看板：店の種類（カフェ・食事・美容・パン・花・ジム）
  add(new THREE.CylinderGeometry(0.02, 0.02, 0.5 * s, 8), M.dark, P(0.95 * s, -1.0 * s, 2.02 * s), { rot: [Math.PI / 2, 0, 0], parent: g, cast: false });
  const sign = new THREE.Group(); sign.position.copy(P(0.95 * s, -1.22 * s, 1.6 * s)); sign.rotation.y = Math.PI / 2; g.add(sign);
  add(new THREE.CylinderGeometry(0.46 * s, 0.46 * s, 0.05, 32), M.white, new THREE.Vector3(), { rot: [Math.PI / 2, 0, 0], parent: sign });
  add(new THREE.TorusGeometry(0.46 * s, 0.025, 8, 40), mat, new THREE.Vector3(), { parent: sign, cast: false });
  trade(kind).forEach((sh) => [1, -1].forEach((f) => { const e = add(new THREE.ShapeGeometry(sh, 20), mat, new THREE.Vector3(0, 0, 0.05 * f), { parent: sign, cast: false, scale: [0.9 * s, 0.9 * s, 1] }); if (f < 0) e.rotation.y = Math.PI; }));
  // 店先：鉢植え、立て看板、パラソルの席
  add(new THREE.CylinderGeometry(0.1, 0.08, 0.16, 12), M.white, P(-0.9 * s, -1.02 * s, 0.08), { parent: g });
  add(new THREE.SphereGeometry(0.15, 14, 10), M.green, P(-0.9 * s, -1.02 * s, 0.28), { parent: g });
  add(box(0.26, 0.4, 0.04), M.dark, P(0.95 * s, -1.5 * s, 0.2), { rot: [-0.25, 0.3, 0], parent: g });
  if (kind % 3 !== 1) {
    const tx = -0.2 * s, ty = -1.85 * s;
    add(new THREE.CylinderGeometry(0.2, 0.2, 0.04, 20), M.white, P(tx, ty, 0.4), { parent: g });
    add(new THREE.CylinderGeometry(0.02, 0.02, 1.0, 8), M.gray, P(tx, ty, 0.5), { parent: g, cast: false });
    add(cone(0.42, 0.03, 0.2, 8), mat, P(tx, ty, 1.12), { parent: g });
    [-0.32, 0.32].forEach((d) => add(new THREE.CylinderGeometry(0.08, 0.08, 0.22, 12), M.white, P(tx + d, ty, 0.11), { parent: g }));
  } else {
    add(box(0.9, 0.06, 0.26), M.white, P(-0.1 * s, -1.75 * s, 0.26), { parent: g });
    [-0.36, 0.36].forEach((d) => add(box(0.06, 0.24, 0.22), M.gray, P(-0.1 * s + d, -1.75 * s, 0.12), { parent: g, cast: false }));
  }
  if (!machiya) { add(box(0.7 * s, 0.14 * s, 0.3 * s), M.white, P(0.5 * s, 0.45 * s, 2.06 * s), { parent: g }); add(new THREE.SphereGeometry(0.16, 12, 8), M.green, P(0.5 * s, 0.45 * s, 2.2 * s), { parent: g, scale: [1.6, 0.8, 1] }); }
  const b = new THREE.Group(); b.position.copy(B(x, y, 2.5)); scene.add(b);
  add(new THREE.SphereGeometry(1, 24, 16), mat, new THREE.Vector3(), { scale: [0.34, 0.24, 0.2], parent: b });
  add(cone(0.08, 0, 0.18, 12), mat, new THREE.Vector3(-0.13, -0.27, 0), { rot: [0, 0, Math.PI - 0.5], parent: b });
  return { mat, win, b, y, on: false, pop: -9 };
}
function pawn(x, y) {
  const g = new THREE.Group(); g.position.copy(B(x, y, 0)); g.scale.setScalar(0.001); scene.add(g);
  add(cone(0.2, 0.07, 0.56, 20), M.white, new THREE.Vector3(0, 0.28, 0), { parent: g });
  add(new THREE.SphereGeometry(0.16, 20, 14), M.white, new THREE.Vector3(0, 0.68, 0), { parent: g });
  return g;
}
function pagoda(x, y, s) {
  for (let i = 0; i < 5; i++) {
    const z = i * 0.52 * s, w = (0.4 - 0.045 * i) * s * 2;
    add(box(w, 0.4 * s, w), M.white, B(x, y, z + 0.2 * s));
    add(cone((1.0 - 0.1 * i) * s, (0.42 - 0.05 * i) * s, 0.14 * s, 4), M.dark, B(x, y, z + 0.46 * s), { rot: Y45 });
  }
  add(new THREE.CylinderGeometry(0.025 * s, 0.025 * s, 0.75 * s, 8), M.dark, B(x, y, 2.95 * s));
  add(new THREE.SphereGeometry(0.06 * s, 12, 8), M.green, B(x, y, 3.35 * s));
}
function tree(x, y, s) {
  add(new THREE.CylinderGeometry(0.05 * s, 0.05 * s, 0.3 * s, 8), M.gray, B(x, y, 0.15 * s));
  add(cone(0.34 * s, 0, 0.75 * s, 20), M.white, B(x, y, 0.62 * s));
  add(cone(0.25 * s, 0, 0.58 * s, 20), M.white, B(x, y, 0.98 * s));
}
function fuji(x, y, s) {
  add(cone(3.2 * s, 0.5 * s, 2.6 * s, 64), M.gray, B(x, y, 1.3 * s), { cast: false });
  add(cone(1.33 * s, 0.53 * s, 0.78 * s, 64), M.white, B(x, y, 2.215 * s), { cast: false });
}
function tower(x, y, s) {
  add(cone(0.55 * s, 0.05 * s, 3.2 * s, 4), M.white, B(x, y, 1.6 * s), { rot: Y45 });
  add(box(0.6 * s, 0.14 * s, 0.6 * s), M.white, B(x, y, 1.15 * s));
  add(box(0.5 * s, 0.07 * s, 0.5 * s), M.green, B(x, y, 1.27 * s), { cast: false });
}
function castle(x, y, s) {
  let z = 0.7 * s;
  add(cone(1.7 * s, 1.35 * s, 0.7 * s, 4), M.gray, B(x, y, 0.35 * s), { rot: Y45 });
  [[0.85, 0.5], [0.62, 0.45], [0.42, 0.4]].forEach(([w, h]) => {
    add(box(2 * w * s, h * s, 1.6 * w * s), M.white, B(x, y, z + (h * s) / 2));
    add(cone(w * 1.75 * s, w * 0.9 * s, 0.16 * s, 4), M.dark, B(x, y, z + h * s + 0.08 * s), { rot: Y45 });
    z += (h + 0.16) * s;
  });
}
function cloud(x, y, z, s) {
  const g = new THREE.Group(); g.position.copy(B(x, y, z)); scene.add(g);
  [[0, 0, 0.42], [0.45, -0.05, 0.32], [-0.42, -0.06, 0.3], [0.18, 0.18, 0.3]].forEach(([dx, dz, r]) => add(new THREE.SphereGeometry(r * s, 16, 12), M.white, new THREE.Vector3(dx * s, dz * s, 0), { scale: [1, 0.8, 0.7], parent: g, cast: false }));
  return { g, x0: x, z0: z };
}

// ---- 世界 ----
// 1つ目のアーチ：左の道は「まだ静かな店」、右の道は「むすぼんが通るとつながる店」
const quiet = [5, 8.4, 11.8].flatMap((y, k) => [shop(-2.8, y, 1, false), shop(2.8, y + 1.5, -1, k === 1)]);
const lively = [12, 8.6, 5.2].flatMap((y, k) => [shop(9.2, y, 1, true), shop(14.8, y - 1.5, -1, k !== 1)]);
const noren = lively.map((sh, i) => { // つながった店には、緑ののれんが出る
  const left = i % 2 === 0, m = add(box(0.06, 0.34, 0.86), M.green, B(left ? 9.2 + 0.63 : 14.8 - 0.63, sh.y, 1.02), { cast: false });
  m.scale.y = 0.001; return m;
});
const guests = lively.map((sh, i) => pawn(i % 2 ? 13.4 : 10.6, sh.y - (i % 2 ? 0.2 : 0.9)));
// 2つ目のアーチ：左の道は4つの輪（できること）、右の道は木の並び
// 4つのメダル（届ける・知る・話す・またつながる）。むすぼんが下を通ると、くるりと回って緑になる
function emblem(kind) {
  const s = new THREE.Shape();
  if (kind === 0) { s.moveTo(-0.3, -0.02); s.lineTo(0.32, 0.24); s.lineTo(0.08, -0.3); s.lineTo(0, -0.08); s.closePath(); } // 紙ひこうき
  else if (kind === 1) { s.absarc(0, 0.13, 0.13, 0, TAU); const b = new THREE.Shape(); b.absarc(0, -0.27, 0.25, 0, Math.PI); b.closePath(); return [s, b]; } // 人
  else if (kind === 2) { s.absellipse(0, 0.04, 0.3, 0.22, 0, TAU); const t = new THREE.Shape(); t.moveTo(-0.2, -0.08); t.lineTo(-0.26, -0.32); t.lineTo(-0.02, -0.15); t.closePath(); return [s, t]; } // 吹き出し
  else { s.moveTo(-0.28, 0); s.lineTo(-0.2, 0.09); s.lineTo(-0.07, -0.06); s.lineTo(0.2, 0.24); s.lineTo(0.29, 0.15); s.lineTo(-0.07, -0.25); s.closePath(); } // チェック
  return [s];
}
const coinMat = flat({ color: 0xffffff, roughness: 0.3, emissive: 0x8a8f8c });
const rings = [3, 6, 9, 12].map((y, i) => {
  const mat = flat({ color: 0xaab3b0, roughness: 0.4 });
  const m = new THREE.Group(); m.position.copy(B(12, y, 2.15)); scene.add(m);
  add(new THREE.CylinderGeometry(0.56, 0.56, 0.07, 56), coinMat, new THREE.Vector3(), { rot: [Math.PI / 2, 0, 0], parent: m });
  add(new THREE.TorusGeometry(0.56, 0.035, 10, 64), mat, new THREE.Vector3(), { parent: m, cast: false });
  emblem(i).forEach((sh) => [1, -1].forEach((f) => { const e = add(new THREE.ShapeGeometry(sh, 24), mat, new THREE.Vector3(0, 0, 0.037 * f), { parent: m, cast: false }); if (f < 0) e.rotation.y = Math.PI; }));
  return { m, mat, y, pop: -9, on: false };
});
const buds = [];
[[20.4, 11.0, 1.1], [27.6, 9.6, 1.2], [20.6, 7.8, 1.2], [27.4, 5.6, 1.1], [21.6, 3.6, 1.3], [26.6, 3.0, 1.2], [20.2, 14.0, 1.3], [27.8, 13.0, 1.3]].forEach(([x, yy, sc]) => {
  tree(x, yy, sc);
  const m = add(new THREE.SphereGeometry(0.13, 16, 12), M.green, B(x, yy, 1.36 * sc)); m.scale.setScalar(0.001); buds.push({ m, y: yy, pop: -9, on: false });
});
// 「LINEの外のしごと」の看板：投稿（写真）、口コミ（星）、つくる（メニューの枠・きらめき）
const starShape = (cx, cy, r) => { const s = new THREE.Shape(); for (let i = 0; i < 10; i++) { const q = (i * Math.PI) / 5 + Math.PI / 2, rr = i % 2 ? r * 0.45 : r; i ? s.lineTo(cx + rr * Math.cos(q), cy + rr * Math.sin(q)) : s.moveTo(cx + rr * Math.cos(q), cy + rr * Math.sin(q)); } s.closePath(); return s; };
const rrect = (x, y, w, h, r) => { const s = new THREE.Shape(); s.moveTo(x + r, y); s.lineTo(x + w - r, y); s.absarc(x + w - r, y + r, r, -Math.PI / 2, 0); s.lineTo(x + w, y + h - r); s.absarc(x + w - r, y + h - r, r, 0, Math.PI / 2); s.lineTo(x + r, y + h); s.absarc(x + r, y + h - r, r, Math.PI / 2, Math.PI); s.lineTo(x, y + r); s.absarc(x + r, y + r, r, Math.PI, Math.PI * 1.5); return s; };
function boardArt(kind) {
  if (kind === 0) { const m1 = new THREE.Shape(); m1.moveTo(-0.5, -0.3); m1.lineTo(-0.15, 0.12); m1.lineTo(0.08, -0.14); m1.lineTo(0.26, 0.04); m1.lineTo(0.5, -0.3); m1.closePath(); const sun = new THREE.Shape(); sun.absarc(0.3, 0.24, 0.09, 0, TAU); return [m1, sun]; } // 写真
  if (kind === 1) return [-0.44, -0.22, 0, 0.22, 0.44].map((x) => starShape(x, 0, 0.11)); // 星5つ
  if (kind === 2) { const out = []; for (let r = 0; r < 2; r++) for (let c = 0; c < 3; c++) out.push(rrect(-0.5 + c * 0.35, -0.3 + r * 0.32, 0.3, 0.27, 0.05)); return out; } // リッチメニューの枠
  if (kind === 3) { const body = rrect(-0.34, -0.3, 0.68, 0.6, 0.16); const hole = new THREE.Path(); hole.absarc(0, 0, 0.16, 0, TAU, true); body.holes.push(hole); const dot = new THREE.Shape(); dot.absarc(0, 0, 0.08, 0, TAU); return [body, dot]; } // カメラ
  const sp = (cx, cy, r) => { const s = new THREE.Shape(); for (let i = 0; i < 8; i++) { const q = (i * Math.PI) / 4, rr = i % 2 ? r * 0.28 : r; i ? s.lineTo(cx + rr * Math.cos(q), cy + rr * Math.sin(q)) : s.moveTo(cx + rr * Math.cos(q), cy + rr * Math.sin(q)); } s.closePath(); return s; };
  return [sp(-0.12, -0.02, 0.26), sp(0.3, 0.2, 0.12), sp(0.28, -0.2, 0.08)]; // きらめき（AIのバナー）
}
const boards = [[21.8, 12.6, 0], [26.2, 11.2, 3], [21.8, 9.6, 1], [26.2, 8.0, 4], [21.8, 6.4, 2]].map(([x, y, kind]) => {
  const g = new THREE.Group(); g.position.copy(B(x, y, 0)); g.rotation.y = x < 24 ? 0.5 : -0.5; scene.add(g);
  add(box(1.5, 1.05, 0.08), M.white, new THREE.Vector3(0, 1.3, 0), { parent: g });
  [-0.55, 0.55].forEach((d) => add(new THREE.CylinderGeometry(0.035, 0.035, 0.8, 8), M.gray, new THREE.Vector3(d, 0.4, 0), { parent: g }));
  const mats = boardArt(kind).map((sh) => { const mat = flat({ color: 0xb4bdba, roughness: 0.5 }); add(new THREE.ShapeGeometry(sh, 20), mat, new THREE.Vector3(0, 1.3, 0.045), { parent: g, cast: false, scale: [1.15, 1.15, 1] }); return mat; });
  return { g, mats, y, pop: -9, on: false };
});
add(new THREE.TorusGeometry(1.5, 0.04, 10, 72), M.green, B(24, 0, 0.04), { rot: [Math.PI / 2, 0, 0], cast: false });
// 日本の景色
function torii(x, y, s) {
  [-1, 1].forEach((k) => add(new THREE.CylinderGeometry(0.09 * s, 0.11 * s, 2.3 * s, 16), M.green, B(x + k * 1.05 * s, y, 1.15 * s)));
  add(box(2.9 * s, 0.16 * s, 0.22 * s), M.green, B(x, y, 2.32 * s));
  add(box(2.4 * s, 0.12 * s, 0.16 * s), M.green, B(x, y, 1.85 * s));
}
function lantern(x, y) {
  add(new THREE.CylinderGeometry(0.05, 0.07, 0.5, 10), M.gray, B(x, y, 0.25));
  add(box(0.22, 0.2, 0.22), M.white, B(x, y, 0.6));
  add(cone(0.24, 0.04, 0.14, 4), M.dark, B(x, y, 0.77), { rot: Y45 });
}
torii(0, 2.2, 1); torii(24, 13.2, 1);
[3.6, 6.9, 10.3].forEach((y) => { lantern(-0.95, y); lantern(0.95, y + 0.4); });
[10.5, 7.5, 4.5].forEach((y) => { lantern(23.05, y); lantern(24.95, y - 0.4); });
// 川：山のほうから2本、通りのあいだをぬって手前へ流れてくる。アーチのてっぺんで、太鼓橋をわたる
const riverMat = new THREE.MeshBasicMaterial({ color: 0xd9ebe6 }), bankMat = new THREE.MeshBasicMaterial({ color: 0xeaf2ef });
function river(pts) {
  const c = new THREE.CatmullRomCurve3(pts.map(([x, y]) => B(x, y, 0)));
  const strip = (half, h, mat) => {
    const N = 160, pos = [], idx = [];
    for (let i = 0; i <= N; i++) {
      const u = i / N, p = c.getPointAt(u), t = c.getTangentAt(u), w = half * (1 + 0.22 * Math.sin(u * 23) + 0.12 * Math.sin(u * 57));
      pos.push(p.x - t.z * w, h, p.z + t.x * w, p.x + t.z * w, h, p.z - t.x * w);
      if (i < N) idx.push(2 * i, 2 * i + 1, 2 * i + 2, 2 * i + 1, 2 * i + 3, 2 * i + 2);
    }
    const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx);
    const m = new THREE.Mesh(g, mat); m.material.side = THREE.DoubleSide; scene.add(m);
  };
  strip(1.12, 0.008, bankMat); strip(0.85, 0.014, riverMat);
  // 岸の石
  for (let i = 0; i < 16; i++) {
    const u = 0.18 + 0.6 * ((i * 0.6180339) % 1), p = c.getPointAt(u), t = c.getTangentAt(u), sd = i % 2 ? 1 : -1, r = 0.12 + 0.1 * ((i * 0.37) % 1);
    add(new THREE.SphereGeometry(r, 10, 8), M.gray, new THREE.Vector3(p.x + t.z * sd * 1.05, r * 0.3, p.z - t.x * sd * 1.05), { scale: [1.3, 0.6, 1], cast: false });
  }
  return c;
}
const rivers = [
  river([[9, 64], [7.5, 44], [3.4, 31], [4.4, 25], [6, 20], [6.7, 13], [5.3, 6], [6.3, -4], [6, -22]]),
  river([[15, 64], [16.5, 44], [21, 31], [20.2, 25], [18, 20], [17.3, 13], [18.7, 6], [17.7, -4], [18, -22]]),
];
// 流れのきらめき（白い線が下流へ流れる）と、鯉
const GL = 56, glints = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.5, 0.035), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.95 }), GL * 2);
glints.frustumCulled = false; scene.add(glints);
const koiGeo = new THREE.CapsuleGeometry(0.07, 0.3, 4, 10), koi = [0, 1, 2, 3, 4, 5].map((i) => {
  const g = new THREE.Group(); scene.add(g);
  add(koiGeo, i % 3 ? M.white : M.green, new THREE.Vector3(), { rot: [0, 0, Math.PI / 2], scale: [1, 1, 0.7], parent: g, cast: false });
  add(cone(0.09, 0, 0.16, 3), i % 3 ? M.white : M.green, new THREE.Vector3(-0.27, 0, 0), { rot: [0, 0, -Math.PI / 2], scale: [0.35, 1, 1], parent: g, cast: false });
  return g;
});
// 太鼓橋：反った床板、緑の欄干、擬宝珠
const BR = 2.1, bridgeMid = [CUM[1] + ARC / 2, CUM[4] + ARC / 2];
const bump = (d) => (Math.abs(d) < BR ? 0.62 * Math.pow(Math.cos((Math.PI * d) / (2 * BR)), 2) : 0);
const bridgeH = (s) => bump(s - bridgeMid[0]) + bump(s - bridgeMid[1]);
bridgeMid.forEach((sm0) => {
  const at = (d, side, h) => { const q = pathAt(sm0 + d); return B(q[0] - q[3] * side, q[1] + q[2] * side, bump(d) + h); };
  for (let d = -BR; d <= BR + 1e-6; d += 0.21) {
    const q = pathAt(sm0 + d), slope = Math.atan((bump(d + 0.05) - bump(d - 0.05)) / 0.1);
    const m = add(box(0.19, 0.05, 1.7), M.white, B(q[0], q[1], bump(d) - 0.005), { rot: [0, Math.atan2(-q[3], q[2]) * -1, slope] });
    m.rotation.order = "YZX"; m.receiveShadow = true;
  }
  [-0.8, 0.8].forEach((side) => {
    const rail = (h, r) => add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(Array.from({ length: 23 }, (_, k) => at(-BR - 0.25 + ((2 * BR + 0.5) * k) / 22, side, h))), 44, r, 8), M.green, new THREE.Vector3());
    rail(0.52, 0.045); rail(0.28, 0.025);
    [-BR - 0.25, -BR / 2, 0, BR / 2, BR + 0.25].forEach((d, k) => {
      const p = at(d, side, 0), end = k === 0 || k === 4, hh = end ? 0.78 : 0.56;
      add(new THREE.CylinderGeometry(end ? 0.075 : 0.045, end ? 0.075 : 0.045, hh, 12), M.green, new THREE.Vector3(p.x, p.y + hh / 2 - (end ? 0 : 0), p.z));
      if (end) { add(new THREE.SphereGeometry(0.1, 14, 10), M.dark, new THREE.Vector3(p.x, p.y + hh + 0.07, p.z), { scale: [1, 1.25, 1] }); add(cone(0.11, 0.075, 0.05, 12), M.dark, new THREE.Vector3(p.x, p.y + hh, p.z)); }
    });
  });
});
// 花びら：いつも、ゆっくり流れている
const PETALS = 130, petalGeo = (() => { // 桜の花びら：先に切れこみのある、しずく形
  const s = new THREE.Shape(); s.moveTo(0, -0.5); s.bezierCurveTo(0.46, -0.34, 0.52, 0.26, 0.15, 0.5); s.lineTo(0, 0.34); s.lineTo(-0.15, 0.5); s.bezierCurveTo(-0.52, 0.26, -0.46, -0.34, 0, -0.5);
  const g = new THREE.ShapeGeometry(s, 10); g.scale(0.15, 0.15, 1); return g;
})();
const petals = new THREE.InstancedMesh(petalGeo, new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, transparent: true, opacity: 0.95 }), PETALS);
[0xf9c3cf, 0xfbd5dc, 0xf6b3c3, 0xfde6ea].forEach((c, k, all) => { for (let i = k; i < PETALS; i += all.length) petals.setColorAt(i, new THREE.Color(c)); });
petals.frustumCulled = false; scene.add(petals);
const petalSeed = Array.from({ length: PETALS }, (_, i) => [((i * 7919) % 1000) / 1000, ((i * 104729) % 1000) / 1000, ((i * 1299709) % 1000) / 1000, ((i * 15485863) % 1000) / 1000]);
const dummy = new THREE.Object3D();
// 着地の輪：跳ねて着くたびに、足もとから広がる
const ripples = Array.from({ length: 8 }, () => {
  const m = new THREE.Mesh(new THREE.RingGeometry(0.5, 0.56, 56), new THREE.MeshBasicMaterial({ color: GREEN, transparent: true, opacity: 0, depthWrite: false }));
  m.rotation.x = -Math.PI / 2; m.position.y = 0.03; scene.add(m); return { m, t: -9 };
});
let ripI = 0;
function ripple(x, z) { const r = ripples[ripI++ % ripples.length]; r.t = clock; r.m.position.set(x, 0.03, z); }
// 遠くを走る列車
const train = new THREE.Group(); scene.add(train);
for (let i = 0; i < 5; i++) {
  add(new THREE.CapsuleGeometry(0.34, 1.9, 6, 12), M.white, new THREE.Vector3(i * 2.75, 0.62, 0), { rot: [0, 0, Math.PI / 2], parent: train, cast: false });
  add(box(2.0, 0.1, 0.72), M.green, new THREE.Vector3(i * 2.75, 0.58, 0), { parent: train, cast: false });
}
add(box(130, 0.12, 0.5), M.pale, B(12, 33, 0.2), { cast: false });
[-40, -25, -10, 5, 20, 35, 50, 64].forEach((x) => add(box(0.3, 0.3, 0.3), M.pale, B(x, 33, 0.05), { cast: false }));
fuji(12, 62, 4.2);
add(new THREE.CircleGeometry(6.4, 64), M.sun, B(18, 96, 17), { cast: false });
pagoda(6, 27, 2.0); pagoda(18, 27, 1.7);
tower(-9, 20, 2.6);
[[-12, 17, 1.5, 4.4], [-13.5, 22, 1.6, 6.2], [-8, 25, 1.4, 3.6], [-15, 27, 1.5, 5.2]].forEach(([x, y, w, h]) => add(box(w, h, w), M.white, B(x, y, h / 2)));
castle(35, 20, 2.2);
[[-6, 5, 1.3], [-7.5, 10, 1.6], [4.2, 3.4, 1.2], [8, 9.5, 1.4], [16, 5, 1.3], [20, 10.5, 1.5], [30, 6, 1.4], [31.5, 12, 1.6], [0, 26, 1.5], [24, 27, 1.5], [12, 23, 1.3]].forEach((t) => tree(...t));
[[-30, 78, 20, 3.0], [12, 82, 16, 2.4], [52, 78, 20, 3.2]].forEach(([x, y, w, h]) => add(new THREE.SphereGeometry(1, 32, 16), M.gray, B(x, y, 0), { scale: [w, h, 0.3], cast: false }));
const clouds = [[-14, 34, 10, 2.6], [2, 40, 12, 3.0], [20, 36, 10.5, 2.6], [36, 42, 12.5, 3.2], [-2, 16, 9, 1.8], [28, 14, 9.5, 2.0]].map((c) => cloud(...c));

// ---------- むすぼん ----------
const mover = new THREE.Group(), spin = new THREE.Group(), parts = {};
spin.position.y = PIVOT; mover.add(spin); scene.add(mover);

// 動かない物を、材料ごとに1つの形にまとめる（描く回数を減らして、スマホでも軽く動くようにする）
function bake() {
  const dyn = new Set([mover, train, glints, petals, floor, ...koi, ...ripples.map((r) => r.m), ...rings.map((r) => r.m), ...boards.map((b) => b.g), ...buds.map((b) => b.m), ...guests, ...noren, ...quiet.map((q) => q.b), ...lively.map((q) => q.b)]);
  clouds.forEach((c) => dyn.add(c.isObject3D ? c : c.g || c.m || c[0]));
  scene.updateMatrixWorld(true);
  const groups = new Map();
  scene.traverse((o) => {
    if (!o.isMesh || o.isInstancedMesh || o.geometry === cordGeo || o.geometry.drawRange.count !== Infinity) return;
    for (let p = o; p; p = p.parent) if (dyn.has(p)) return;
    const key = `${o.material.uuid}|${o.castShadow}|${o.receiveShadow}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(o);
  });
  groups.forEach((list) => {
    if (list.length < 2) return;
    const keep = ["position", "normal", "uv"].filter((n) => list.every((m) => m.geometry.attributes[n]));
    const geos = list.map((m) => {
      let g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
      Object.keys(g.attributes).forEach((n) => { if (!keep.includes(n)) g.deleteAttribute(n); });
      g.applyMatrix4(m.matrixWorld); return g;
    });
    const merged = new THREE.Mesh(mergeGeometries(geos, false), list[0].material);
    merged.castShadow = list[0].castShadow; merged.receiveShadow = list[0].receiveShadow; merged.frustumCulled = false;
    scene.add(merged);
    list.forEach((m) => m.removeFromParent()); geos.forEach((g) => g.dispose());
  });
}
bake();
const hidden = [paleCord, floor, petals, glints, ...ripples.map((r) => r.m)];
const ink = makeInk(renderer, hidden), buddy = makeBuddy(ink, 0.0058);
{ // 影だけを落とす、見えない体
  const m = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });
  const b = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.58, 1.0, 24), m); b.position.y = 0.6; b.castShadow = true; mover.add(b); hidden.push(mover);
}
let signs = null; const loadMascot = () => makeSigns(buddy.over).then((f) => { const team = makeTeam(buddy.over, buddy.mesh); signs = (...a) => { f(...a); team(...a); }; });
const FACE = {
  idle: { smile: 0.6 },
  roll: { armLeft: 96, armRight: 96, open: 0.75, smile: 0.9 },
  run: { armLeft: 34, armRight: 34, open: 0.35, smile: 0.9 },
};
// 場面ごとの演技。スクロールの場所だけで決まり、ひとりでに次へは進まない（止まる所は public/assets/nav.js の STOPS と同じ）
const PLAYS = [[0.1, 0.275, ["stop", "busy", "who"], 0.15, 0.0475], [0.42, 0.545, ["restaurant", "hotel", "salon", "lesson", "consult", "ec"], 0.452, 0.012], [0.345, 0.415, ["connect"], 0, 1], [0.283, 0.337, ["find"], 0, 1]];
const act = { name: null, scene: -1, i: 0, t: 0, biz: -1, lines: [...document.querySelectorAll(".copy .hush span")], kinds: [...document.querySelectorAll("#kinds button")] };
function play(dt, x, lit, more) {
  const n = PLAYS.findIndex(([a, b]) => x > a && x < b);
  if (n !== act.scene) { act.scene = n; act.t = 0; }
  if (n >= 0) {
    const [, , list, first, gap] = PLAYS[n]; act.t += dt; act.i = Math.max(0, Math.min(list.length - 1, Math.round((x - first) / gap)));
    act.name = list[act.i];
  } else act.name = x > 0.6 && x < 0.735 && lit >= 0 ? ["send", "know", "talk", "bond"][lit] : x > 0.75 && x < 0.895 ? ["post", "review", "make"][more] : null;
  act.biz = n === 1 ? act.i : -1; act.link = n === 2 ? act.t > 1.75 : x >= 0.415;
  act.lines.forEach((l, i) => l.classList.toggle("dim", n === 0 && i !== act.i));
  act.kinds.forEach((l, i) => { l.classList.toggle("lit", i === act.biz); const on = String(i === act.biz); if (l.getAttribute("aria-pressed") !== on) l.setAttribute("aria-pressed", on); });
}
// 上のメニューから飛ぶ時だけ、ころころ転がっていく（スクロールの時は走る）
const ball = { on: false, a: 0, w: 0, dir: 1, want: false };
document.addEventListener("jump", (e) => { ball.want = e.detail; });
let goal = null; document.addEventListener("goal", (e) => { goal = e.detail; }); // 行き先が決まったら、文と看板は先に替わる（進む時も戻る時も同じ）
function tumble(dt, ds, dx, dy, far) {
  if (ball.want && !ball.on && far > 0.03) { ball.on = true; ball.a = 0; ball.w = 0; ball.dir = 0; }
  if (!ball.on) return 0;
  const go = ball.want || far > 0.02;
  if (go) {
    const e = camera.matrixWorld.elements, side = Math.sign(ds) * (dx * e[0] - dy * e[2]); // 画面で右へ進む時は、右まわり
    if (!ball.dir || Math.abs(side) > 0.4) ball.dir = side < 0 ? -1 : 1;
    ball.w += (ball.dir * (360 + 440 * sm(speed, 2, 14)) - ball.w) * (1 - Math.exp(-dt * 9)); ball.a += ball.w * dt;
  } else { // 着いたら、立った向きまで回りきって止まる
    if (ball.end === undefined) { const d = ball.w < 0 ? -1 : 1; ball.end = d * 360 * Math.ceil((d * ball.a + 40) / 360); }
    ball.a += (ball.end - ball.a) * (1 - Math.exp(-dt * 8));
    if (Math.abs(ball.end - ball.a) < 5) { ball.on = false; ball.a = 0; ball.end = undefined; happyT = clock; return 0; }
  }
  if (go) ball.end = undefined;
  return 1;
}
function dress(face, moving, o) {
  const w = face === "hello" ? { smile: 1, open: (clock * 2.3) % 1 < 0.22 ? 0.25 : 0.7, armLeft: 20, armRight: 128 + 24 * Math.sin(clock * 9), noBlink: true } : { ...FACE[o.run > 0.2 ? "run" : face] };
  const az = (Math.atan2(camera.position.x - mover.position.x, camera.position.z - mover.position.z) * 180) / Math.PI;
  w.act = act.name; w.scaleX = 1 + 0.5 * o.sq; w.scaleY = 1 - o.sq; w.roll = o.roll; w.tuck = o.tuck;
  // 演技の間は、こちらを振り向く。走りだしたら前を向く
  act.turn = (act.turn || 0) + ((ball.on || act.name && o.run < 0.4 && !o.tuck ? 1 : 0) - (act.turn || 0)) * (1 - Math.exp(-o.dt * 7));
  const rel = ((((o.yaw - az + 180) % 360) + 360) % 360) - 180;
  buddy.draw(o.dt, clock, w, o.run, rel * (1 - act.turn), camera, mover.position);
}
// マウス（PCだけ）：むすぼんが気づく・花びらがマウスの風で舞う・押すとぴょんと跳ねる
const fine = matchMedia("(hover: hover) and (pointer: fine)").matches && !matchMedia("(prefers-reduced-motion: reduce)").matches;
const ms = { x: -1e4, y: -1e4, px: 0, py: 0, vx: 0, vy: 0, t: -99 };
const scr = { x: -1e4, y: -1e4, r: 80 };
let lookYaw = 0, hopT = -9, hopLanded = true, canHop = false, happyT = -9, hot = false;
const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), hitP = new THREE.Vector3();
const camR = new THREE.Vector3(), camU = new THREE.Vector3(), pq = new THREE.Vector3();
const pOff = new Float32Array(PETALS * 3), pVel = new Float32Array(PETALS * 3);
if (fine) {
  addEventListener("pointermove", (e) => {
    if (e.pointerType !== "mouse") return;
    if (ms.t < 0) { ms.px = e.clientX; ms.py = e.clientY; }
    ms.x = e.clientX; ms.y = e.clientY; ms.t = clock;
  }, { passive: true });
  addEventListener("click", (e) => { // むすぼんを押すと、ぴょんと跳ねる（リンクやボタンの上では何もしない）
    if (!canHop || clock - hopT < 0.75 || (e.target.closest && e.target.closest("a,button,summary,dialog,header"))) return;
    if (Math.hypot(e.clientX - scr.x, e.clientY - scr.y) < scr.r) { hopT = clock; hopLanded = false; }
  });
}
const qY = new THREE.Quaternion(), qR = new THREE.Quaternion(), qP = new THREE.Quaternion();
const AX = { x: new THREE.Vector3(1, 0, 0), y: new THREE.Vector3(0, 1, 0), nz: new THREE.Vector3(0, 0, -1) };

// ---------- カメラ（章ごとに撮り方を変える） ----------
// [p, むすぼんからの位置(x,y,z), 見る点(むすぼんから), 絶対座標か]
const CAM = [
  [0.0, [0, -7.2, 1.7], [0, 0, 0.85]],
  [0.06, [0, -7.2, 1.7], [0, 0, 0.85]],
  [0.12, [2.6, -8.5, 4.4], [0, 3.5, 0.6]],     // うしろから。道の先に富士山
  [0.22, [2.6, -8.5, 4.4], [0, 3.5, 0.6]],
  [0.265, [-2, -12, 8], [0, 0, 0.4]],           // アーチの上を見わたす
  [0.33, [1.4, -7.6, 2.1], [0, 0, 0.9]],        // 正面。むすぼんがこちらへ跳ねてくる
  [0.41, [1.4, -7.6, 2.1], [0, 0, 0.9]],
  [0.427, [0, -9.5, 1.5], [0, 0, 1.7]],         // 大きく跳ねる
  [0.48, [2.4, -8.2, 3.6], [0, 3.5, 0.9]],      // 輪をくぐっていくのを、斜めうしろから
  [0.6, [2.4, -8.2, 3.6], [0, 3.5, 0.9]],
  [0.64, [2, -12, 8], [0, 0, 0.4]],
  [0.7, [-1.4, -7.6, 2.1], [0, 0, 0.9]],
  [0.765, [-1.4, -7.6, 2.1], [0, 0, 0.9]],
  [0.815, [12, -24, 30], [12, 7.5, 0], true],   // 高くのぼる。道が「m」に見える
  [0.865, [12, -24, 30], [12, 7.5, 0], true],
  [0.94, [0, -5.0, 1.45], [0, 0, 1.22]],        // むすぼんの目の前まで下りてくる
  [1.0, [0, -5.0, 1.45], [0, 0, 1.22]],
];
// sh：スマホの上下の帯が出ている時の、見えている高さ。構図はこれで決め、帯が隠れて増えた分は下に足すだけにする（絵が動かず、文字と重ならない）
const small = document.createElement("div");
let portrait = false, vw = 1, vh = 1, sh = 1, dirty = true, below = false; // dirty：大きさを変えた直後は絵が消えているので、必ず描き直す
function resize() {
  vw = canvas.clientWidth; vh = canvas.clientHeight;
  if (!small.isConnected) {
    small.id = "svh";
    small.style.cssText = "position:fixed;top:0;left:0;width:0;height:100svh;visibility:hidden;pointer-events:none";
    document.body.append(small);
  }
  sh = Math.min(vh, small.offsetHeight || vh);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, dprCap));
  renderer.setSize(vw, vh, false); dirty = true;
  camera.aspect = vw / sh; portrait = vw / sh < 0.9;
  camera.fov = portrait ? 46 : 32;
  camera.updateProjectionMatrix();
}
const cp = new THREE.Vector3(), cl2 = new THREE.Vector3(), pa = new THREE.Vector3(), pb = new THREE.Vector3(), la = new THREE.Vector3(), lb = new THREE.Vector3();
function camKey(k, mx, my, lift, pos, look) {
  const d = portrait && !k[3] ? 1.45 : 1, hz = portrait && !k[3] ? 1.25 : 1;
  if (k[3]) { pos.copy(B(k[1][0], k[1][1] - (portrait ? 14 : 0), k[1][2] + (portrait ? 16 : 0))); look.copy(B(...k[2])); }
  else { pos.copy(B(mx + k[1][0] * d, my + k[1][1] * d, k[1][2] * hz + lift * 0.5)); look.copy(B(mx + k[2][0], my + k[2][1], k[2][2] + lift * 0.6)); }
}
function applyCamera(p, mx, my, lift) {
  let i = 1; while (i < CAM.length - 1 && p > CAM[i][0]) i++;
  const a = CAM[i - 1], b = CAM[i], u = sm(p, a[0], b[0]);
  camKey(a, mx, my, lift, pa, la); camKey(b, mx, my, lift, pb, lb);
  cp.lerpVectors(pa, pb, u); cl2.lerpVectors(la, lb, u);
  camera.position.copy(cp); camera.lookAt(cl2);
  // 主役を、文字と重ならない側へ寄せる（PCは右、スマホは上）
  const off = lerp(lerp(portrait ? 0.17 : 0.2, 0.2, sm(p, 0.77, 0.815)), 0, sm(p, 0.87, 0.94));
  if (portrait) camera.setViewOffset(vw, sh, 0, sh * off, vw, vh);
  else camera.setViewOffset(vw, sh, -vw * off, 0, vw, vh);
}

// ---------- 進行（スクロールにぴったり合わせる） ----------
const ui = {
  copies: [...document.querySelectorAll(".copy")], fps: document.getElementById("fps"), load: document.getElementById("loading"),
  dawn: document.getElementById("dawn"), dusk: document.getElementById("dusk"), hint: document.getElementById("hint"),
  feats: [...document.querySelectorAll("#feat li")], more: [...document.querySelectorAll("#more li")], bar: document.getElementById("bar"),
  say: document.getElementById("say"), scrim: document.getElementById("scrim"),
};
let prevH = 0, prevAir = false, readyAt = 0, lowFps = 0, dprCap = 2;
let target = 0, along = 0, prog = 0, lastS = 0, speed = 0, yaw = 0, last = performance.now(), frames = 0, fpsT = 0, clock = 0, ready = false, forced = null;
const trackEl = document.getElementById("track");
let reading = -1e9, covered = false, drawn = -1, settle = 0; // 旅のあとの「よくある質問」が画面をおおったら、3Dは描かない
const readScroll = () => { const j = window.__journey, max = j ? j.max() : trackEl.offsetHeight - vh, y = j ? j.y() : scrollY; target = max > 0 ? cl(y / max) : 0; covered = y > max + vh; below = max > 0 && y > max + 0.5; if (!below && canvas.style.height) fit(); if (y > max + 2) reading = performance.now(); };
document.addEventListener("journey", () => readScroll());
addEventListener("scroll", readScroll, { passive: true });
const tmp = new THREE.Color(), pv = new THREE.Vector3();
const angTo = (from, to) => from + ((((to - from + 180) % 360) + 360) % 360) - 180;

function tick(now) {
  if (stopped) return;
  requestAnimationFrame(tick);
  // 絵がかくれている時と下の文を読んでいる間は描かない。ただし、いまの場面を描き終えてから休む（下で読み直したり、メニューで移ったりしたあとに戻っても、古い場面を見せない）
  const arrived = Math.abs(target * SPAN - along) < 0.002 && Math.abs(target * SPAN - drawn) < 0.002 && settle <= 0;
  if (ready && forced === null && !dirty && arrived && (covered || now - reading < 160)) { last = now; along = target * SPAN; return; }
  const dt = Math.min(0.05, (now - last) / 1000); last = now; clock += dt;
  if (!ready) return;
  if (forced !== null) target = forced;
  if (covered && forced === null && Math.abs(target * SPAN - along) >= 0.002) { along = target * SPAN; settle = 45; } // かくれている間は一気に合わせ、むすぼんの向きが落ち着くまで少しだけ描く
  along += (target * SPAN - along) * (1 - Math.exp(-dt * 9)); // スクロールに、ほぼそのまま付いていく
  prog = pace(along);
  const { s, piece, u } = sAt(prog);
  const [mx, my, dx, dy] = pathAt(s);
  speed = lerp(speed, Math.abs(s - lastS) / Math.max(dt, 1e-3), 1 - Math.exp(-dt * 10)); const ds = s - lastS; lastS = s;
  const moving = sm(speed, 0.1, 1.5);
  const bb = 0.5 - 0.5 * Math.cos(TAU * clock * 1.1);

  // 動き方：奥へ行く道とアーチは「転がる」、こちらへ来る道は「跳ねる」、谷では「大きく宙返り」
  let run = 0; let lift = 0.04 * bb * (1 - moving), sq = -0.03 * (bb - 0.5) * (1 - moving), pitch = 0, wantYaw = 0, face = "idle";
  const heading = (Math.atan2(dx, -dy) * 180) / Math.PI;
  if (piece === 2 || piece === 3) { // 1つ目のアーチを転がる（3回転）
    run = moving; wantYaw = heading; face = "roll";
  } else if (piece === 6 || piece === 7) { // 2つ目のアーチを転がる（3回転）
    run = moving; wantYaw = heading; face = "roll";
  } else if (piece === 4 || piece === 8) { // こちらへ跳ねてくる
    const d = piece === 4 ? s - CUM[2] : s - CUM[5], h = Math.abs(Math.sin((Math.PI * d) / 1.75));
    lift += 0.5 * h; sq += 0.16 * Math.pow(1 - h, 5) - 0.06 * h; wantYaw = heading; face = "roll";
    if (prevH > 0.25 && h <= 0.25 && moving > 0.3) ripple(mx, -my);
    prevH = h;
  } else if (piece === 5) { // 谷で大きく宙返り
    lift += 2.3 * 4 * u * (1 - u); pitch = 360 * sm(u, 0.05, 0.95); wantYaw = lerp(0, 180, sm(u, 0.1, 0.9));
    sq -= 0.1 * Math.abs(1 - 2 * u) * sm(u, 0, 0.15) * (1 - sm(u, 0.85, 1)); face = "roll";
  } else if (piece >= 9) { // さいご：高く跳ねて1回転し、目の前に着地する
    const v = cl((prog - 0.875) / 0.06);
    lift += 1.5 * 4 * v * (1 - v); wantYaw = 360 * sm(v, 0.05, 0.95);
    sq += 0.2 * Math.exp(-Math.pow((prog - 0.94) / 0.008, 2)) - 0.08 * Math.sin(Math.PI * v);
    face = v > 0.02 && v < 0.98 ? "roll" : "hello";
  }
  if (moving < 0.2 && face === "roll" && piece !== 5) face = "idle";
  if (piece === 1) { // はじまり：空から降ってきて、はずんで着地する
    wantYaw = 0;
    const t = (clock - readyAt) / 1.15; if (moving < 0.2 && t > 1.1 && (t - 1.1) % 6 < 2.4) face = 'hello';
    if (t < 1 && prog < 0.03) { const e = 1 - t, b = Math.abs(Math.cos(t * Math.PI * 2.5)) * e * e; lift += 7 * b; sq += 0.12 * Math.max(0, 0.25 - b) * e; face = "roll"; }
  }
  const rolling = tumble(dt, ds, dx, dy, Math.abs(target * SPAN - along));
  if (rolling) { run = 0; pitch = 0; face = "roll"; sq = 0; lift = Math.max(lift, 0.2 * Math.abs(Math.sin((ball.a * 1.5 * Math.PI) / 180))); } // 三角なので、角でコトンコトンと弾む
  // マウス：止まっているときだけ、カーソルのほうを向く・近づくと手を振る・押すと跳ねる
  canHop = fine && moving < 0.25 && piece !== 5 && lift < 0.3 && !(piece === 1 && clock - readyAt < 1.4);
  const mdt = Math.max(dt, 1e-3);
  ms.vx = lerp(ms.vx, (ms.x - ms.px) / mdt, 0.35); ms.vy = lerp(ms.vy, (ms.y - ms.py) / mdt, 0.35); ms.px = ms.x; ms.py = ms.y;
  let wantLook = 0, isNear = false, over = false;
  if (fine && clock - ms.t < 4) {
    pv.copy(B(mx, my, lift + bridgeH(s) + 0.8)).project(camera);
    scr.x = (pv.x * 0.5 + 0.5) * vw; scr.y = (-pv.y * 0.5 + 0.5) * vh;
    pv.copy(B(mx, my, lift + bridgeH(s) + 1.6)).project(camera);
    scr.r = Math.max(56, Math.abs((-pv.y * 0.5 + 0.5) * vh - scr.y) * 0.95);
    const dist = Math.hypot(ms.x - scr.x, ms.y - scr.y);
    if (canHop) {
      ndc.set((ms.x / vw) * 2 - 1, -((ms.y / vh) * 2 - 1)); ray.setFromCamera(ndc, camera);
      if (ray.ray.intersectPlane(ground, hitP)) {
        const want = (Math.atan2(hitP.x - mx, hitP.z + my) * 180) / Math.PI;
        const d = ((((want - yaw + 180) % 360) + 360) % 360) - 180;
        wantLook = Math.max(-32, Math.min(32, d)) * (dist < scr.r * 0.5 ? dist / (scr.r * 0.5) : 1);
      }
      isNear = dist < scr.r * 1.5; over = dist < scr.r;
    }
  }
  lookYaw = lerp(lookYaw, wantLook, 1 - Math.exp(-dt * (wantLook === 0 ? 3 : 6)));
  const ht = (clock - hopT) / 0.55;
  if (ht < 1) { lift += 0.95 * Math.sin(Math.PI * ht); sq -= 0.12 * Math.sin(Math.PI * ht); face = "hello"; }
  else if (!hopLanded) { hopLanded = true; happyT = clock; ripple(mx, -my); }
  if (clock - happyT < 0.9) { const a = clock - happyT; sq += 0.2 * Math.exp(-9 * a) * Math.cos(16 * a); face = "hello"; }
  if (isNear && face === "idle") face = "hello";
  if (over !== hot) { hot = over; document.documentElement.classList.toggle("hot", hot); }

  const air = lift > 0.45;
  if (prevAir && !air && (piece === 1 || piece === 5 || piece >= 9)) ripple(mx, -my);
  prevAir = air;
  yaw = lerp(yaw, angTo(yaw, wantYaw), piece === 5 || piece >= 9 ? 1 : 1 - Math.exp(-dt * 7));

  const deck = bridgeH(s);
  mover.position.set(mx, lift + deck, -my);
  qY.setFromAxisAngle(AX.y, THREE.MathUtils.degToRad(yaw + lookYaw + 4 * Math.sin(clock * 1.3) * (1 - moving)));
  qR.setFromAxisAngle(AX.nz, THREE.MathUtils.degToRad(2.5 * Math.sin(clock * 2.1) * (1 - moving)));
  qP.setFromAxisAngle(AX.x, THREE.MathUtils.degToRad(pitch));
  spin.quaternion.copy(qY).multiply(qR).multiply(qP);
  spin.scale.set(1 + 0.5 * sq, 1 - sq, 1 + 0.5 * sq);

  const gx = goal ?? along, litNow = gx < 0.6 ? -1 : gx < 0.6425 ? 0 : gx < 0.6755 ? 1 : gx < 0.703 ? 2 : 3, moreNow = gx > 0.846 ? 2 : gx > 0.8055 ? 1 : 0; play(dt, along, litNow, moreNow); if (rolling) act.name = null;
  applyCamera(prog, mx, my, lift + deck);
  dress(face, moving, { dt, sq, run, roll: rolling ? ball.a : -pitch, tuck: rolling || (pitch > 8 && pitch < 352) ? 1 : 0, yaw: yaw + lookYaw });
  sun.position.set(mx + 12, 22, -my + 14); sun.target.position.set(mx, 0, -my);
  const wide = sm(prog, 0.77, 0.815) * (1 - sm(prog, 0.87, 0.93));
  scene.fog.near = lerp(22, 60, wide); scene.fog.far = lerp(95, 190, wide);

  // つながっていく：通った所まで紐が緑になる
  paleCord.visible = prog > 0.062; // 立っている間は、足の間に紐が見えないようにする
  cordGeo.setDrawRange(0, Math.max(0, Math.floor((s / TOTAL) * SEGS)) * PER);
  lively.forEach((sh, i) => {
    const on = s > CUM[2] + (LEG - sh.y) - 1.2;
    if (on && !sh.on) sh.pop = clock; sh.on = on;
    sh.mat.color.lerp(tmp.set(on ? GREEN : OFF), 0.18);
    sh.win.color.lerp(tmp.set(on ? 0xffe6b8 : 0x4b5351), 0.12); sh.win.emissive.lerp(tmp.set(on ? 0x9a7430 : 0x000000), 0.12);
    sh.b.scale.setScalar(1 + (on ? 0.35 * Math.exp(-6 * (clock - sh.pop)) * Math.sin(14 * (clock - sh.pop)) : 0));
    const g = guests[i], want = on ? 1 : 0.001; g.scale.setScalar(lerp(g.scale.x, want, 0.14));
    noren[i].scale.y = lerp(noren[i].scale.y, want, 0.12);
    g.position.y = on ? 0.07 * Math.abs(Math.sin(clock * 3 + i)) : 0;
  });
  quiet.forEach((sh, k) => { // さいごに、静かだった店もつながる
    const on = prog > 0.8 + 0.007 * k;
    if (on && !sh.on) sh.pop = clock; sh.on = on;
    sh.mat.color.lerp(tmp.set(on ? GREEN : OFF), 0.18);
    sh.win.color.lerp(tmp.set(on ? 0xffe6b8 : 0x4b5351), 0.12); sh.win.emissive.lerp(tmp.set(on ? 0x9a7430 : 0x000000), 0.12);
    sh.b.position.y = 2.5 + 0.05 * Math.sin(clock * 1.2 + k);
    sh.b.scale.setScalar(1 + (on ? 0.35 * Math.exp(-6 * (clock - sh.pop)) * Math.sin(14 * (clock - sh.pop)) : 0));
  });
  rings.forEach((r, i) => {
    const on = s > CUM[3] + r.y - 0.2;
    if (on && !r.on) r.pop = clock; r.on = on;
    r.mat.color.lerp(tmp.set(on ? GREEN : 0xaab3b0), 0.2);
    const born = sm(prog, 0.413 + 0.007 * i, 0.433 + 0.007 * i), age = clock - r.pop; // 宙返りのあいだに、メダルがあらわれる
    const kick = on ? Math.exp(-2.6 * age) : 0;
    r.m.scale.setScalar(Math.max(0.001, born) * 0.8 * (1 + 0.35 * kick));
    r.m.position.y = 2.15 + 0.07 * Math.sin(clock * 1.6 + i * 1.3) + 0.45 * kick * Math.sin(Math.min(1, age * 1.4) * Math.PI);
    r.m.rotation.y = (on ? TAU * 2 * (1 - Math.exp(-3.2 * age)) : 0) + 0.18 * Math.sin(clock * 0.9 + i);
    ui.feats[i].classList.toggle("lit", i <= litNow);
  });
  buds.forEach((bd) => { // 通った木に、緑の実がつく
    const on = s > CUM[5] + (LEG - bd.y) - 1;
    if (on && !bd.on) bd.pop = clock; bd.on = on;
    bd.m.scale.setScalar(on ? 1 + 0.5 * Math.exp(-6 * (clock - bd.pop)) * Math.sin(14 * (clock - bd.pop)) : Math.max(0.001, bd.m.scale.x * 0.8));
  });
  boards.forEach((bd) => { // 通りすぎると、看板の絵が順に緑になる
    const on = s > CUM[5] + (LEG - bd.y) - 1.2;
    if (on && !bd.on) bd.pop = clock; bd.on = on;
    const age = clock - bd.pop;
    bd.mats.forEach((m, i) => m.color.lerp(tmp.set(on && age > i * 0.09 ? GREEN : 0xb4bdba), 0.2));
    bd.g.scale.setScalar(Math.max(0.001, (1 + (on ? 0.12 * Math.exp(-5 * age) * Math.cos(12 * age) : 0)) * (1 - sm(prog, 0.868, 0.9)))); // さいごの場面では、看板はしまう
  });
  ui.more.forEach((li, i) => li.classList.toggle("lit", i <= moreNow));
  const wind = fine && clock - ms.t < 1.5, mv = Math.hypot(ms.vx, ms.vy);
  if (fine) { camR.setFromMatrixColumn(camera.matrixWorld, 0); camU.setFromMatrixColumn(camera.matrixWorld, 1); }
  const damp = Math.exp(-dt * 2.4), back = Math.exp(-dt * 0.8);
  for (let i = 0; i < PETALS; i++) {
    const q = petalSeed[i], t = clock * (0.25 + 0.25 * q[3]);
    const px = mx + (((q[0] * 34 + t * 1.6) % 34) - 17), pz = -my + (((q[1] * 34 + t * 0.5) % 34) - 22), py = 7.5 - ((q[2] * 7.5 + t * 0.9) % 7.5);
    const j = i * 3;
    if (fine) { // マウスの風：近くの花びらが、動かした向きへふわっと流れる
      if (wind && mv > 60) {
        pq.set(px + pOff[j], py + pOff[j + 1], pz + pOff[j + 2]).project(camera);
        const ex = (pq.x * 0.5 + 0.5) * vw - ms.x, ey = (-pq.y * 0.5 + 0.5) * vh - ms.y, dd = Math.hypot(ex, ey);
        if (dd < 170 && pq.z < 1) {
          const f = (1 - dd / 170) * Math.min(1, mv / 1100) * 46 * dt, ux = (ms.vx / mv) * 0.75 + (ex / (dd + 1)) * 0.25, uy = (ms.vy / mv) * 0.75 + (ey / (dd + 1)) * 0.25;
          pVel[j] += (camR.x * ux - camU.x * uy) * f; pVel[j + 1] += (camR.y * ux - camU.y * uy) * f + 0.25 * f; pVel[j + 2] += (camR.z * ux - camU.z * uy) * f;
        }
      }
      pVel[j] *= damp; pVel[j + 1] *= damp; pVel[j + 2] *= damp;
      pOff[j] = (pOff[j] + pVel[j] * dt) * back; pOff[j + 1] = (pOff[j + 1] + pVel[j + 1] * dt) * back; pOff[j + 2] = (pOff[j + 2] + pVel[j + 2] * dt) * back;
    }
    dummy.position.set(px + 0.4 * Math.sin(t * 2 + i) + pOff[j], py + pOff[j + 1], pz + pOff[j + 2]);
    const tw = 1.4 * (Math.abs(pVel[j]) + Math.abs(pVel[j + 1]) + Math.abs(pVel[j + 2]));
    dummy.rotation.set(t * 2.2 + i + 0.9 * Math.sin(t * 3 + i) + tw, t * 1.5 + i * 2 + tw * 0.7, i + 0.5 * Math.sin(t * 2.3 + i));
    dummy.scale.setScalar(0.75 + 0.6 * q[3]);
    dummy.updateMatrix(); petals.setMatrixAt(i, dummy.matrix);
  }
  dummy.scale.setScalar(1);
  petals.instanceMatrix.needsUpdate = true;
  ripples.forEach((r) => { const g = (clock - r.t) / 0.9; r.m.visible = g < 1; if (g < 1) { r.m.scale.setScalar(1 + 3.2 * g); r.m.material.opacity = 0.55 * (1 - g) * (1 - g); } });
  for (let i = 0; i < GL * 2; i++) { // 水のきらめき
    const c = rivers[i < GL ? 0 : 1], k = i % GL, u = 0.12 + 0.62 * (((k * 0.6180339) % 1 + clock * (0.012 + 0.006 * (k % 3))) % 1);
    const p = c.getPointAt(u), t = c.getTangentAt(u), off = (((k * 0.37) % 1) - 0.5) * 1.3;
    dummy.position.set(p.x + t.z * off, 0.02, p.z - t.x * off);
    dummy.rotation.set(-Math.PI / 2, 0, Math.atan2(-t.z, t.x)); dummy.rotation.order = "YXZ";
    dummy.rotation.set(-Math.PI / 2, Math.atan2(-t.z, t.x), 0);
    const fade = Math.sin(Math.PI * ((u - 0.12) / 0.62)); dummy.scale.set(0.5 + ((k * 0.73) % 1), 1, Math.max(0.01, fade));
    dummy.updateMatrix(); glints.setMatrixAt(i, dummy.matrix);
  }
  dummy.scale.set(1, 1, 1); dummy.rotation.order = "XYZ";
  glints.instanceMatrix.needsUpdate = true;
  koi.forEach((g, i) => { // 鯉は上流へ、ゆらゆら泳ぐ
    const c = rivers[i % 2], u = 0.74 - ((i * 0.17 + clock * 0.008 * (1 + 0.3 * i)) % 0.5), p = c.getPointAt(u), t = c.getTangentAt(u), off = 0.35 * Math.sin(clock * 0.7 + i * 2);
    g.position.set(p.x + t.z * off, 0.035, p.z - t.x * off);
    g.rotation.y = Math.atan2(t.z, -t.x) + 0.25 * Math.sin(clock * 5 + i);
  });
  train.position.set(-48 + ((clock * 5.5) % 120), 0.3, -33);
  clouds.forEach((c, k) => { c.g.position.x = c.x0 + 2.5 * Math.sin(clock * 0.07 + k * 1.7); c.g.position.y = c.z0 + 0.2 * Math.sin(clock * 0.6 + k); });

  // 光：朝（桃色）→ 昼（白）→ 午後（金色）→ 明るい白
  ui.dawn.style.opacity = String(1 - sm(prog, 0.08, 0.3));
  ui.dusk.style.opacity = String(sm(prog, 0.46, 0.58) * (1 - sm(prog, 0.72, 0.8)));
  const warm = 1 - sm(prog, 0.08, 0.3) + 0.8 * sm(prog, 0.46, 0.58) * (1 - sm(prog, 0.72, 0.8));

  // 案内の文字：スクロールに合わせて流れてきて、流れていく
  let ch = 0;
  ui.copies.forEach((c, i) => {
    const { inn, out, shown, on, reached } = copyAt(i, along);
    c.style.visibility = shown ? "visible" : "hidden";
    c.style.opacity = String(inn * (1 - out));
    c.style.transform = c.dataset.fx === "side" ? `translateX(${(1 - inn) * -70 + out * 40}px)` : c.dataset.fx === "wide" ? `scale(${1.04 - 0.04 * inn + 0.03 * out})` : `translateY(${(1 - inn) * 60 - out * 60}px)`;
    c.classList.toggle("on", on);
    if (reached) ch = i;
  });
  // さいごの吹き出し：むすぼんの頭の上から、ぽんと出る
  const k = sm(prog, 0.93, 0.96);
  ui.scrim.style.opacity = String(1 - sm(prog, 0.87, 0.93));
  ui.say.style.visibility = k > 0.01 ? "visible" : "hidden";
  if (k > 0.01) {
    pv.copy(B(mx, my, 1.52 + lift)).project(camera);
    const w = ui.say.offsetWidth, x = Math.max(w / 2 + 12, Math.min(vw - w / 2 - 12, (pv.x * 0.5 + 0.5) * vw)), y = (-pv.y * 0.5 + 0.5) * vh;
    ui.say.style.opacity = String(Math.min(1, k * 2));
    ui.say.style.transform = `translate(${x}px,${y}px) translate(-50%,-100%) scale(${k * (1 + 0.14 * Math.sin(Math.PI * k))})`;
  }
  ui.hint.style.opacity = prog < 0.02 || prog > 0.985 ? "1" : "0"; // 最後にも「つづきがある」合図を出す
  ui.bar.style.transform = `scaleX(${along / SPAN})`;

  signs(dt, clock, rolling ? { x: 9, lit: -1, more: 0, biz: -1, link: act.link } : { x: along, lit: litNow, more: moreNow, biz: act.biz, link: act.link }, camera, vw, vh, sh); dirty = false; drawn = along; settle--; ink.render(scene, camera, buddy.over);
  frames++;
  if (now - fpsT > 500) {
    const f = (frames * 1000) / (now - fpsT); ui.fps.textContent = `${Math.round(f)} fps`; frames = 0; fpsT = now;
    // 重い端末では、絵の細かさを自動で下げて、動きのなめらかさを守る
    lowFps = f < 24 ? lowFps + 1 : 0;
    if (lowFps >= 5 && dprCap > 1.25 && forced === null) { dprCap = dprCap > 2 ? 2 : dprCap > 1.5 ? 1.5 : 1.25; lowFps = 0; resize(); }
  }
}
// スマホの上下の帯が出入りして高さが変わった時：下の文を読んでいる間は絵の大きさを変えず、旅へ戻った時に合わせる
const fit = () => {
  canvas.style.height = ""; const w = canvas.clientWidth, h = canvas.clientHeight;
  if (w === vw && h !== vh && below && Math.abs(h - vh) < 160) canvas.style.height = vh + "px";
  else if (w !== vw || h !== vh) resize();
};
addEventListener("resize", () => { fit(); readScroll(); });
resize(); readScroll();
requestAnimationFrame(tick);
loadMascot().then(() => {
  ui.load.classList.add("done"); setTimeout(() => { ui.load.hidden = true; }, 700); ready = true; readyAt = clock; window.__ready = true;
  window.__p = (v) => { forced = v; }; // 確認用：進み具合を直接決める
  window.__scr = scr; // 確認用：むすぼんの画面上の場所
}).catch((e) => { stop(); console.error(e); });
