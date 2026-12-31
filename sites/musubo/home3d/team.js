// 「お店が増えても、見る場所はひとつ。」の場面。業種ごとのむすぼんが集まって、ひとつのチームになる
import * as THREE from "three";
import { Puppet } from "../../../apps/web/src/v8/musubot/character/stage";
import { DEFAULT_POSE } from "../../../apps/web/src/v8/musubot/character/pose";
import { ACTS, PARTS as P, rig } from "./acts.js";
import { svgPaint } from "./buddy.js";
const W = 1100,
  H = 900,
  G = 860,
  INK = "#0c0f0e",
  GREEN = "#2f9e62",
  GOLD = "#f2b53a",
  RED = "#e5533f";
const { shape, ring, at, pop, cl } = P,
  sm = (t, a, b) => {
    const u = cl((t - a) / (b - a));
    return u * u * (3 - 2 * u);
  };
const CREW = [
  ["restaurant", -188],
  ["salon", 188],
  ["hotel", -302],
  ["lesson", 318],
  ["consult", -416],
  ["ec", 446],
]; // 真ん中に近い順に来る
export function makeTeam(over, buddy) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("aria-hidden", "true");
  svg.style.cssText = "position:absolute;width:0;height:0;overflow:hidden";
  document.body.appendChild(svg);
  const pup = new Puppet(svg);
  const cv = document.createElement("canvas");
  cv.width = W * 1.5;
  cv.height = H * 1.5;
  const c = cv.getContext("2d");
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.NoColorSpace;
  tex.premultiplyAlpha = true;
  tex.anisotropy = 4;
  const mat = new THREE.ShaderMaterial({
    uniforms: { map: { value: tex }, a: { value: 1 } },
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    toneMapped: false,
    vertexShader:
      "varying vec2 v; void main(){ v = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
    fragmentShader:
      "varying vec2 v; uniform sampler2D map; uniform float a; void main(){ gl_FragColor = texture2D(map, v) * a; }",
  });
  const m = new THREE.Mesh(new THREE.PlaneGeometry(1, H / W), mat);
  m.renderOrder = -2; // 看板の裏から紐が出る
  m.visible = false;
  m.frustumCulled = false;
  over.add(m);
  const cord = (w, f) => {
    for (const [k, col] of [
      [w, INK],
      [w * 0.5, GREEN],
    ]) {
      c.lineWidth = k;
      c.strokeStyle = col;
      c.lineCap = c.lineJoin = "round";
      c.beginPath();
      f();
      c.stroke();
    }
  };
  function one(t, x, s, name, o) {
    const run = o.run || 0,
      yaw = o.yaw || 0,
      li = Math.sin(t * 14) * run,
      sw = Math.cos(t * 14) * run,
      sd = Math.sin((yaw * Math.PI) / 180),
      fr = Math.cos((yaw * Math.PI) / 180),
      blink = (t + x) % 3.3 < 0.12 ? 0 : 1,
      A = name && ACTS[name];
    const p = {
      ...DEFAULT_POSE,
      smile: 0.9,
      armLeft: 22,
      armRight: 22,
      time: t,
      boil: (Math.floor(t * 5 + x) % 4) & 3,
      eyeLeft: blink,
      eyeRight: blink,
      yaw,
      ...(A && !run ? A.pose(t) : {}),
      ...o.pose,
    };
    p.tilt = (p.tilt || 0) + li * 6 * Math.abs(fr) + sd * 6 * run;
    p.y = Math.abs(li) * 9 + (o.jump || 0);
    p.armLeft += sw * 26;
    p.armRight -= sw * 26;
    p.scaleY = o.sq || 1;
    p.scaleX = 2 - p.scaleY;
    Object.assign(p, {
      footLeftX: sw * 26 * sd,
      footLeftY: Math.max(0, li) * 18 - sw * 7 * fr,
      footRightX: -sw * 26 * sd,
      footRightY: Math.max(0, -li) * 18 + sw * 7 * fr,
    });
    c.save();
    c.translate(W / 2 + x, G);
    c.scale(s, s);
    c.save();
    c.globalAlpha *= 0.14;
    ring(c, 0, 4, Math.max(20, 78 * (1 - (o.jump || 0) / 420)), 9, INK, 0);
    c.restore();
    pup.draw(p, "");
    svgPaint(c, pup.element, {});
    const r = rig(p);
    if (A?.hat)
      r.body(c, () => {
        A.hat(c, t);
        A.top?.(c, t);
      });
    if (A && !run) A.hold(c, r, t, pop((t - o.since) / 0.35));
    o.hold?.(r, s);
    c.restore();
  }
  function paint(t) {
    const q = cv.width / W;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, cv.width, cv.height);
    c.setTransform(q, 0, 0, q, 0, 0);
    const all = 0.75 + CREW.length * 0.17 + 0.75; // 全員がそろう時
    const wide = 540 * sm(t, 0.35, 1.7);
    if (wide > 4)
      cord(12, () => {
        for (let x = -wide; x <= wide; x += 20)
          c[x === -wide ? "moveTo" : "lineTo"](W / 2 + x, G + 6 + 2.5 * Math.sin(x * 0.017));
      });
    CREW.map((v, i) => [...v, i])
      .reverse()
      .forEach(([n, x, i]) => {
        // 外の人ほど奥
        const a = 0.75 + i * 0.17,
          u = sm(t, a, a + 0.75),
          side = Math.sign(x),
          here = t > a + 0.75;
        if (t < a) return;
        const w = (t - all - 0.25 * (x / 446 + 1)) % 4.2,
          hop =
            here && t < a + 1.15
              ? 34 * Math.sin(((t - a - 0.75) / 0.4) * Math.PI)
              : t > all && w > 0 && w < 0.42
                ? 52 * Math.sin((w / 0.42) * Math.PI)
                : 0; // ときどき、左から順に跳ねる
        one(t, side * (640 - (640 - Math.abs(x)) * u), 0.62, n, {
          run: here ? 0 : 1,
          yaw: here ? 0 : -58 * side,
          jump: hop,
          since: a + 0.75,
        });
      });
    // 真ん中のむすぼん。上の画面から、紐をつたって下りてくる
    const d = cl(t / 0.5),
      y = 430 * (1 - d * d),
      land = t - 0.5,
      sq = land > 0 ? 1 - 0.2 * Math.exp(-land * 7) * Math.cos(land * 19) : 1.08;
    one(t, 0, 1.02, null, {
      jump: y,
      sq,
      pose: {
        armRight: 150 + 4 * Math.sin(t * 3),
        armLeft: land < 0 ? 140 : t < all ? 118 + 24 * Math.sin(t * 13) : 112 + 10 * Math.sin(t * 4),
        open: 0.55,
        smile: 1,
        happy: t > all && (t - all) % 4.2 < 1.6 ? 1 : 0,
        tilt: 3 * Math.sin(t * 2.2),
      },
      hold: (r, s) => {
        const [x, yy] = r.R,
          top = -G / s;
        cord(13, () => {
          c.moveTo(x + 16, yy + 62 + 5 * Math.sin(t * 4));
          c.quadraticCurveTo(x + 20, yy + 24, x, yy);
          c.quadraticCurveTo(x - 14 + 6 * Math.sin(t * 2.4), (yy + top) / 2, x + 4, top);
        });
      },
    });
    const w = (t - all) % 4.2;
    if (t > all && w < 1.8)
      [
        [-120, 176, 0, 1],
        [128, 150, 0.15, 0],
        [-20, 118, 0.3, 2],
      ].forEach(([x, y0, dl, k]) => {
        const v = w - dl;
        if (v < 0) return;
        at(c, W / 2 + x, y0 + 400 - 34 * v, k ? -10 : 10, pop(v / 0.3) * (1 - cl((v - 1.1) / 0.35)) * 0.95, () =>
          k === 1 ? shape(c, P.HEART, RED, 5) : shape(c, P.STAR, k ? GOLD : GREEN, 5),
        );
      });
  }
  const scrim = document.getElementById("scrim"); // この場面だけ、文字の下のぼかしを文字の幅までにする
  let t = 0,
    a = 0,
    drawn = -1;
  const p = new THREE.Vector3(),
    Z = new THREE.Vector3(0, 0, 1);
  return (dt, clock, st, camera, vw, vh, sh = vh) => {
    const on = st.x > 0.94 && st.x < 0.995;
    scrim.classList.toggle("team", on);
    if (on && a <= 0) {
      t = 0;
      drawn = -1;
    }
    a = Math.max(0, Math.min(1, a + dt * (on ? 9 : -5)));
    m.visible = a > 0;
    buddy.visible = !(st.x > 0.92 && st.x < 1);
    if (!a) return;
    t += dt;
    if (t - drawn > 1 / 32) {
      drawn = t;
      paint(t);
      tex.needsUpdate = true;
    }
    const tall = vw / sh < 0.9,
      w = tall ? Math.min(vw * 0.98, sh * 0.52) : 850 * Math.min(vw / 1440, sh / 860),
      cx = tall ? 0.5 : 0.7,
      bottom = (tall ? (sh < 720 ? 0.625 : 0.655) : 0.945) * sh + 40 * (1 - a);
    p.set(cx * 2 - 1, 1 - ((bottom - (w * H) / W / 2) / vh) * 2, 0.5).unproject(camera);
    const dir = p.sub(camera.position),
      fw = Z.clone().applyQuaternion(camera.quaternion).negate(),
      depth = 6;
    dir.multiplyScalar(depth / dir.dot(fw));
    m.position.copy(camera.position).add(dir);
    m.scale.setScalar(((2 * depth * Math.tan((camera.fov * Math.PI) / 360)) / sh) * w);
    m.quaternion.copy(camera.quaternion);
    mat.uniforms.a.value = a;
  };
}
