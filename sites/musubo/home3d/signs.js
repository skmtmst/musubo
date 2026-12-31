// 本物の画面を、緑の紐でつるした看板にする。場面に合わせて上から下り、終わると上がる。
import * as THREE from "three";
const INK = "#0c0f0e",
  GREEN = "#2f9e62",
  CORD = 700;
const rnd = (n) => {
  const x = Math.sin(n * 91.7) * 43758.5;
  return x - Math.floor(x) - 0.5;
};
// 少しだけゆがんだ四角。2回なぞって手描きに見せる
function box(c, x, y, w, h, r, seed, amp) {
  const pts = [],
    add = (px, py, nx, ny) => {
      const k = amp * rnd(seed + pts.length);
      pts.push([px + nx * k, py + ny * k]);
    };
  const side = (x0, y0, x1, y1, nx, ny) => {
    for (let i = 0; i <= 5; i++) add(x0 + ((x1 - x0) * i) / 5, y0 + ((y1 - y0) * i) / 5, nx, ny);
  };
  side(x + r, y, x + w - r, y, 0, 1);
  side(x + w, y + r, x + w, y + h - r, 1, 0);
  side(x + w - r, y + h, x + r, y + h, 0, 1);
  side(x, y + h - r, x, y + r, 1, 0);
  c.beginPath();
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  let m = mid(pts[pts.length - 1], pts[0]);
  c.moveTo(...m);
  pts.forEach((p, i) => {
    const q = mid(p, pts[(i + 1) % pts.length]);
    c.quadraticCurveTo(p[0], p[1], q[0], q[1]);
  });
  c.closePath();
}
function cord(c, x, y0, y1, seed) {
  for (const [w, col] of [
    [24, INK],
    [12, GREEN],
  ]) {
    c.lineWidth = w;
    c.strokeStyle = col;
    c.lineCap = "round";
    c.beginPath();
    c.moveTo(x, y0);
    for (let i = 1; i <= 8; i++) c.lineTo(x + 5 * rnd(seed + i), y0 + ((y1 - y0) * i) / 8);
    c.stroke();
  }
}
function draw(img, phone, seed) {
  const cv = document.createElement("canvas"),
    pad = phone ? 14 : 46,
    iw = phone ? img.width * 0.8 : img.width,
    ih = phone ? img.height * 0.8 : img.height;
  cv.width = iw + pad * 2;
  cv.height = CORD + ih + pad * 2;
  const c = cv.getContext("2d", { willReadFrequently: true }),
    y = CORD;
  (phone ? [0.5] : [0.16, 0.84]).forEach((f, i) => cord(c, cv.width * f, 0, y + pad, seed + i * 20));
  if (phone) c.drawImage(img, pad, y + pad, iw, ih);
  else {
    box(c, 12, y + 12, cv.width - 24, ih + pad * 2 - 24, 30, seed, 9);
    c.fillStyle = GREEN;
    c.fill();
    c.lineWidth = 12;
    c.strokeStyle = INK;
    c.stroke();
    c.save();
    box(c, pad, y + pad, iw, ih, 22, seed + 50, 5);
    c.clip();
    c.drawImage(img, pad, y + pad, iw, ih);
    c.restore();
    box(c, pad, y + pad, iw, ih, 22, seed + 50, 5);
    c.lineWidth = 8;
    c.stroke();
  }
  return cv;
}
// まだ画面を見せられない業種は、名前だけの木札にする
function plate([name, sub], seed) {
  const cv = document.createElement("canvas");
  cv.width = 900;
  cv.height = CORD + 400;
  const c = cv.getContext("2d", { willReadFrequently: true }),
    y = CORD;
  [0.16, 0.84].forEach((f, i) => cord(c, 900 * f, 0, y + 40, seed + i * 20));
  box(c, 14, y + 14, 872, 372, 40, seed, 9);
  c.fillStyle = "#fff";
  c.fill();
  c.lineWidth = 13;
  c.strokeStyle = INK;
  c.stroke();
  c.textAlign = "center";
  c.fillStyle = INK;
  c.font = `800 ${name.length > 6 ? 96 : 112}px "MPLUS1 HP","M PLUS 1","Hiragino Sans",sans-serif`;
  c.fillText(name, 450, y + 160);
  c.font = '500 46px "MPLUS1 HP","M PLUS 1","Hiragino Sans",sans-serif';
  c.fillText(sub, 450, y + 238);
  box(c, 340, y + 274, 220, 74, 36, seed + 9, 4);
  c.fillStyle = "#E3F1E9";
  c.fill();
  c.lineWidth = 7;
  c.stroke();
  c.fillStyle = INK;
  c.font = '700 40px "MPLUS1 HP","M PLUS 1","Hiragino Sans",sans-serif';
  c.fillText("準備中", 450, y + 326);
  return cv;
}
// ほかのアプリから戻った時など、描画の部品が作り直されると canvas の中身は空になる。消えない普通のデータに写して持つ
function keep(cv) {
  const { width: w, height: h } = cv,
    { data } = cv.getContext("2d").getImageData(0, 0, w, h),
    tex = new THREE.DataTexture(new Uint8Array(data.buffer), w, h);
  tex.flipY = true;
  tex.generateMipmaps = true;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.needsUpdate = true;
  return tex;
}
const isPhone = (k) => k === "phone" || k === "stamp-card"; // スマホの形の看板
const load = (src) =>
  new Promise((ok, ng) => {
    const i = new Image();
    i.onload = () => ok(i);
    i.onerror = ng;
    i.src = src;
  });
// [画面, 幅(px・横1440の時), 中心x(0〜1), 上の端(px), 出る条件]
const SIGNS = [
  ["phone", 214, 0.86, 96, (o) => o.x > 0.345 && o.x < 0.412],
  ["ledger", 580, 0.765, 92, (o) => o.biz === 0],
  ...[
    ["ホテル", "お部屋と宿泊プラン"],
    ["美容室・サロン", "担当とカルテ"],
    ["教室・レッスン", "クラスと月謝"],
    ["相談・士業", "日程とオンライン面談"],
    ["ネットショップ", "お買い物とマイル"],
  ].map((t, i) => [t, 430, 0.765, 92, (o) => o.biz === i + 1]),
  ["broadcasts", 500, 0.745, 92, (o) => o.x > 0.6 && o.x < 0.73 && o.lit === 0],
  ["friends", 500, 0.745, 92, (o) => o.x < 0.73 && o.lit === 1],
  ["chats", 500, 0.745, 92, (o) => o.x < 0.73 && o.lit === 2],
  ["stamp-card", 214, 0.86, 96, (o) => o.x < 0.75 && o.lit === 3],
  ["posts", 500, 0.745, 92, (o) => o.x > 0.765 && o.x < 0.89 && o.more === 0],
  ["google", 500, 0.745, 92, (o) => o.x > 0.765 && o.x < 0.89 && o.more === 1],
  ["banner", 500, 0.745, 92, (o) => o.x > 0.765 && o.x < 0.89 && o.more === 2],
  ["hq", 400, 0.8, 92, (o) => o.x > 0.925 && o.x < 1.008],
];
export async function makeSigns(over) {
  const imgs = {};
  await Promise.all(
    ["800 96px", "500 46px", "700 40px"].map((f) => document.fonts.load(`${f} "MPLUS1 HP"`, "ホ").catch(() => 0)),
  );
  await Promise.all(
    [...new Set(SIGNS.map((s) => s[0]).filter((k) => typeof k === "string"))].map(async (k) => {
      imgs[k] = await load(`/assets/home3d/${k}.${isPhone(k) ? "png" : "jpg"}`);
    }),
  );
  const list = SIGNS.map(([k, w, cx, top, when], i) => {
    const cv = typeof k === "string" ? draw(imgs[k], isPhone(k), i * 100 + 7) : plate(k, i * 100 + 7),
      tex = keep(cv);
    tex.colorSpace = THREE.NoColorSpace;
    tex.premultiplyAlpha = true;
    tex.anisotropy = 8;
    const mat = new THREE.ShaderMaterial({
      uniforms: { map: { value: tex }, gray: { value: 0 } },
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
        "varying vec2 v; uniform sampler2D map; uniform float gray; void main(){ vec4 c = texture2D(map, v); float g = dot(c.rgb, vec3(.3, .59, .11)); gl_FragColor = vec4(mix(c.rgb, vec3(g) * .82 + .12 * c.a, gray), c.a); }",
    });
    const g = new THREE.PlaneGeometry(1, cv.height / cv.width);
    g.translate(0, -cv.height / cv.width / 2, 0); // 紐の上の端を軸にゆれる
    const m = new THREE.Mesh(g, mat);
    m.renderOrder = -1;
    m.visible = false;
    m.frustumCulled = false;
    over.add(m);
    return {
      m,
      w,
      cx,
      top,
      when,
      h: cv.height / cv.width,
      cord: CORD / cv.width,
      y: -1,
      v: 0,
      sw: 0,
      phone: isPhone(k),
    };
  });
  window.__signs = list; // 確認用：看板の動きを外から数える
  const p = new THREE.Vector3(),
    q = new THREE.Quaternion(),
    Z = new THREE.Vector3(0, 0, 1);
  return (dt, clock, st, camera, vw, vh, sh = vh) => {
    camera.updateMatrixWorld();
    const tall = vw / sh < 0.9;
    list.forEach((s, i) => {
      const u = s.m.material.uniforms.gray,
        off = s.phone && st.x < 0.44 && !st.link ? 1 : 0;
      u.value += (off - u.value) * Math.min(1, dt * 7);
      if (s.phone && st.link && !s.link && s.y > -0.5) s.v -= 1.1;
      s.link = st.link;
      const want = s.when(st),
        on = want && (s.y > -0.6 || !list.some((o) => o !== s && o.y > -0.6)),
        k = on ? 70 : 90,
        d = on ? 14.5 : 19; // 前の看板が上がってから下りる。震えない強さで止める
      for (let h = Math.min(dt, 0.1), n = Math.ceil(h * 120), j = 0; j < n; j++) {
        s.v += (((on ? 0 : -1.04) - s.y) * k - s.v * d) * (h / n);
        s.y += (s.v * h) / n;
      }
      if (!on && s.y < -1) {
        s.y = -1;
        s.v = 0;
      }
      s.m.visible = s.y > -0.995;
      if (!s.m.visible) return;
      const w = tall
          ? (s.phone ? vw * 0.3 : vw * 0.74) * Math.min(1, Math.max(0.6, (sh / 844) ** 2))
          : s.w * Math.min(vw / 1440, (sh / 860) * 1.15),
        full = s.h * w,
        top = (tall ? 62 : s.top) - s.cord * w,
        y = top + s.y * (full - s.cord * w + 120);
      p.set((tall ? (s.phone ? 0.8 : 0.5) : s.cx) * 2 - 1, 1 - (y / vh) * 2, 0.5).unproject(camera);
      const dir = p.sub(camera.position),
        fw = Z.clone().applyQuaternion(camera.quaternion).negate(),
        depth = 6;
      dir.multiplyScalar(depth / dir.dot(fw));
      s.m.position.copy(camera.position).add(dir);
      s.m.scale.setScalar(((2 * depth * Math.tan((camera.fov * Math.PI) / 360)) / sh) * w);
      s.ang = 0.007 * Math.sin(clock * 1.5 + i);
      q.setFromAxisAngle(Z, s.ang);
      s.m.quaternion.copy(camera.quaternion).multiply(q);
    });
  };
}
