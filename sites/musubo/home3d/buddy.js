// 管理画面の案内役と同じむすぼんの絵を、3Dの場面の中に立てる。
import * as THREE from "three";
import { Puppet } from "../../../apps/web/src/v8/musubot/character/stage";
import { DEFAULT_POSE } from "../../../apps/web/src/v8/musubot/character/pose";
import { makeActor } from "./acts.js";

const BOX = { x: -260, y: -420, s: 520 }; // 絵の枠（単位は先生の絵の座標）
const paths = new Map();
const path = (d) => {
  let p = paths.get(d);
  if (!p) {
    if (paths.size > 600) paths.clear();
    p = new Path2D(d);
    paths.set(d, p);
  }
  return p;
};
function applyT(c, t) {
  if (!t) return;
  for (const [, f, raw] of t.matchAll(/(\w+)\(([^)]*)\)/g)) {
    const a = raw
      .trim()
      .split(/[\s,]+/)
      .map(Number);
    if (f === "translate") c.translate(a[0], a[1] || 0);
    else if (f === "scale") c.scale(a[0], a[1] ?? a[0]);
    else if (f === "rotate") {
      const [d, x = 0, y = 0] = a;
      c.translate(x, y);
      c.rotate((d * Math.PI) / 180);
      c.translate(-x, -y);
    } else if (f === "skewX") c.transform(1, 0, Math.tan((a[0] * Math.PI) / 180), 1, 0, 0);
    else if (f === "matrix") c.transform(...a);
  }
}
/** むすぼんの SVG を、同じ形のまま canvas に描く */
export function svgPaint(c, el, inh) {
  const g = (n) => el.getAttribute(n),
    tag = el.tagName;
  if (tag === "defs" || tag === "clipPath") return;
  if (g("display") === "none" || g("visibility") === "hidden") return;
  const op = g("opacity");
  if (op !== null && Number(op) <= 0) return;
  c.save();
  if (op !== null) c.globalAlpha *= Number(op);
  applyT(c, g("transform"));
  const clip = g("clip-path");
  if (clip) {
    const d = el.ownerDocument.getElementById(clip.slice(5, -1))?.firstElementChild?.getAttribute("d");
    if (d) c.clip(path(d));
  }
  const st = {
    fill: g("fill") ?? inh.fill,
    stroke: g("stroke") ?? inh.stroke,
    w: g("stroke-width") ?? inh.w,
    cap: g("stroke-linecap") ?? inh.cap,
    join: g("stroke-linejoin") ?? inh.join,
  };
  if (tag === "g") for (const k of el.children) svgPaint(c, k, st);
  else {
    let p = null;
    if (tag === "path") {
      const d = g("d");
      if (d) p = path(d);
    } else if (tag === "ellipse" || tag === "circle") {
      const rx = Math.max(0, Number(g("rx") ?? g("r") ?? 0)),
        ry = Math.max(0, Number(g("ry") ?? g("r") ?? 0));
      if (rx && ry) {
        p = new Path2D();
        p.ellipse(Number(g("cx") || 0), Number(g("cy") || 0), rx, ry, 0, 0, 7);
      }
    }
    if (p) {
      if (st.fill && st.fill !== "none") {
        c.fillStyle = st.fill;
        c.fill(p);
      }
      if (st.stroke && st.stroke !== "none") {
        c.strokeStyle = st.stroke;
        c.lineWidth = Number(st.w || 1);
        c.lineCap = st.cap || "butt";
        c.lineJoin = st.join || "miter";
        c.stroke(p);
      }
    }
  }
  c.restore();
}
export function makeBuddy(ink, unit) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("aria-hidden", "true");
  svg.style.cssText = "position:absolute;width:0;height:0;overflow:hidden";
  document.body.appendChild(svg);
  const pup = new Puppet(svg);
  const cv = document.createElement("canvas");
  cv.width = cv.height = 1536;
  const c = cv.getContext("2d");
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.NoColorSpace;
  tex.anisotropy = 4;
  tex.premultiplyAlpha = true;
  const mat = new THREE.ShaderMaterial({
    uniforms: { map: { value: tex }, tD: ink.depth, px: ink.px },
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    toneMapped: false,
    vertexShader:
      "varying vec2 v; void main(){ v = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
    // 前にある物にはかくれる。足もとの地面にはめり込ませない
    fragmentShader:
      "varying vec2 v; uniform sampler2D map; uniform highp sampler2D tD; uniform vec2 px; void main(){ if (texture2D(tD, gl_FragCoord.xy * px).x < gl_FragCoord.z - 0.0012) discard; gl_FragColor = texture2D(map, v); }",
  });
  const geo = new THREE.PlaneGeometry(BOX.s * unit, BOX.s * unit);
  geo.translate((BOX.x + BOX.s / 2) * unit, (-BOX.y - BOX.s / 2) * unit, 0);
  const mesh = new THREE.Mesh(geo, mat);
  const over = new THREE.Scene();
  over.add(mesh);
  const cur = { ...DEFAULT_POSE };
  let stride = 0,
    boil = 0,
    boilT = 0,
    drawn = -9;
  const actor = makeActor();
  return {
    over,
    mesh,
    // want: 目標の姿勢 / run: 走る強さ 0〜1 / yaw: 画面に対する向き（度）
    draw(dt, clock, want, run, yaw, camera, pos) {
      actor.step(dt, clock, want.act || null);
      const ap = run > 0.5 ? null : actor.pose();
      if (ap) want = { ...want, ...ap };
      const k = 1 - Math.exp(-dt * 14);
      for (const n of ["armLeft", "armRight", "open", "happy", "smile", "wide", "lookX", "grin", "crouch", "tuck"])
        cur[n] += ((want[n] ?? DEFAULT_POSE[n]) - cur[n]) * k;
      cur.scaleX = want.scaleX;
      cur.scaleY = want.scaleY;
      cur.roll = want.roll || 0;
      cur.yaw = ((((yaw + 180) % 360) + 360) % 360) - 180;
      mesh.position.copy(pos);
      mesh.quaternion.copy(camera.quaternion);
      if ((boilT += dt) > 0.2) {
        boilT = 0;
        boil = (boil + 1 + Math.floor(Math.random() * 2)) % 4;
      }
      stride += dt * 15 * run;
      if (clock - drawn < 1 / 32) return;
      drawn = clock;
      const sw = Math.cos(stride) * run,
        li = Math.sin(stride) * run,
        fr = Math.cos((cur.yaw * Math.PI) / 180),
        sd = Math.sin((cur.yaw * Math.PI) / 180);
      const blink = clock % 3.7 < 0.12 && !want.noBlink ? 0 : 1;
      const pose = {
        ...cur,
        boil,
        time: clock,
        tilt: li * 6 * Math.abs(fr) + sd * 7 * run + (want.tilt || 0),
        y: Math.abs(li) * 9,
        eyeLeft: blink,
        eyeRight: blink,
        armLeft: cur.armLeft + sw * 28,
        armRight: cur.armRight - sw * 28,
        footLeftX: sw * 26 * sd,
        footLeftY: Math.max(0, li) * 18 - sw * 7 * fr,
        footRightX: -sw * 26 * sd,
        footRightY: Math.max(0, -li) * 18 + sw * 7 * fr,
      };
      pup.draw(pose, "");
      const q = cv.width / BOX.s;
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.clearRect(0, 0, cv.width, cv.height);
      c.setTransform(q, 0, 0, q, -BOX.x * q, -BOX.y * q);
      svgPaint(c, pup.element, {});
      actor.paint(c, pose);
      tex.needsUpdate = true;
    },
  };
}
