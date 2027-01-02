// むすぼんの着せ替えと、場面ごとの演技。座標は先生の絵と同じ（足もとが0、上がマイナス）
import { BODY, LIMBS } from "../../../apps/web/src/v8/musubot/character/design";
import {
  BODY_TOP,
  cosDeg,
  halfWidthAt,
  leanAt,
  rotatePoint,
  sinDeg,
  wrapAngle,
} from "../../../apps/web/src/v8/musubot/character/geometry";
const INK = "#0c0f0e",
  GREEN = "#2f9e62",
  GOLD = "#f2b53a",
  RED = "#e5533f",
  PAPER = "#fff",
  PALE = "#dcefe4",
  GRAY = "#c9cfcb";
const memo = new Map();
const P2 = (d) => {
  let p = memo.get(d);
  if (!p) memo.set(d, (p = new Path2D(d)));
  return p;
};
const shape = (c, d, fill = PAPER, w = 4.6, stroke = INK) => {
  const p = P2(d);
  if (fill) {
    c.fillStyle = fill;
    c.fill(p);
  }
  if (w) {
    c.strokeStyle = stroke;
    c.lineWidth = w;
    c.lineJoin = c.lineCap = "round";
    c.stroke(p);
  }
};
const ring = (c, x, y, rx, ry, fill = PAPER, w = 4.6, stroke = INK) => {
  c.beginPath();
  c.ellipse(x, y, rx, ry, 0, 0, 7);
  if (fill) {
    c.fillStyle = fill;
    c.fill();
  }
  if (w) {
    c.strokeStyle = stroke;
    c.lineWidth = w;
    c.stroke();
  }
};
const at = (c, x, y, rot, s, f) => {
  if (s <= 0.01) return;
  c.save();
  c.translate(x, y);
  c.rotate((rot * Math.PI) / 180);
  c.scale(s, s);
  f(c);
  c.restore();
};
const cl = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v)),
  pop = (u) => {
    u = cl(u);
    return u === 0 ? 0 : 1 + 1.6 * Math.pow(u - 1, 3) + 0.6 * Math.pow(u - 1, 2);
  };
const STAR = "M0 -15L4.4 -4.8L15 -4L6.6 3.4L9.4 14L0 8L-9.4 14L-6.6 3.4L-15 -4L-4.4 -4.8Z",
  HEART = "M0 12C-20 -2 -13 -17 0 -7C13 -17 20 -2 0 12Z";

/** 姿勢から、頭・手の位置を求める（frame.ts と同じ計算） */
function rig(p) {
  const yaw = wrapAngle(p.yaw),
    cy = cosDeg(yaw),
    sy = sinDeg(yaw),
    slim = Math.sqrt(cy * cy + 0.5 * sy * sy),
    sx = p.scaleX * slim,
    legs = -(LIMBS.legLength - 4) * (1 - p.crouch) - p.y,
    a = p.tilt + (p.roll || 0);
  const mid = rotatePoint(0, BODY.centerY * p.scaleY, a),
    cx = mid[0],
    cyy = mid[1] + legs;
  const on = (x, y) => {
    const o = rotatePoint(x * sx, (y - BODY.centerY) * p.scaleY, a);
    return [o[0] + cx, o[1] + cyy];
  };
  const hand = (side, ang) => {
    const out = sinDeg(wrapAngle(side * 80 + yaw)),
      y = BODY_TOP * 0.4,
      s = on(halfWidthAt(y) * out * 0.96 + leanAt(y, cy), y);
    return [s[0] + sinDeg(ang) * LIMBS.armLength * out, s[1] + cosDeg(ang) * LIMBS.armLength];
  };
  return {
    a,
    cy,
    sy,
    on,
    L: hand(-1, p.armLeft),
    R: hand(1, p.armRight),
    body(c, f) {
      c.save();
      c.translate(cx, cyy);
      c.rotate((a * Math.PI) / 180);
      c.scale(sx, p.scaleY);
      c.translate(0, -BODY.centerY);
      f(c);
      c.restore();
    },
  };
}
const wave = (t, f, a, b) => a + (b - a) * (0.5 - 0.5 * Math.cos(t * f * Math.PI * 2));

const chefHat = (c) => {
  shape(
    c,
    "M-40 -150C-66 -160 -74 -196 -48 -206C-46 -232 -14 -240 -2 -224C14 -240 44 -230 42 -206C66 -196 58 -160 30 -152Z",
  );
  shape(c, "M-43 -168Q-6 -156 33 -168L31 -144Q-6 -132 -41 -144Z");
  shape(c, "M-20 -182V-196M-4 -180V-200M14 -182V-196", null, 3);
};
const bellCap = (c) => {
  shape(c, "M-46 -152L-42 -190Q-6 -200 34 -190L38 -152Q-6 -138 -46 -152Z", GREEN);
  shape(c, "M-47 -160Q-6 -146 39 -160L38 -148Q-6 -133 -46 -148Z", INK, 3);
  ring(c, -5, -193, 6, 5, GOLD, 3.4);
  shape(c, "M-30 -176L-28 -188M18 -176L17 -188", null, 3, GOLD);
};
const gradCap = (c) => {
  shape(c, "M-38 -150L-36 -178H28L32 -150Q-4 -138 -38 -150Z", INK, 3);
  shape(c, "M-76 -184L-4 -208L68 -184L-4 -162Z", "#27312d");
};
const tassel = (c, t) => {
  c.save();
  c.translate(-4, -186);
  c.rotate(0.12 * Math.sin(t * 3));
  shape(c, "M0 0Q34 4 52 10V34", null, 4, GOLD);
  shape(c, "M46 32H58L61 54H43Z", GOLD, 3.4);
  c.restore();
};
const hair = (c) => {
  shape(
    c,
    "M-62 -128C-74 -170 -44 -214 0 -206C36 -222 72 -188 56 -150C62 -138 58 -128 50 -122C46 -142 32 -156 14 -162C-10 -150 -36 -150 -46 -142C-54 -138 -56 -132 -62 -128Z",
    INK,
    3,
  );
  shape(c, "M-30 -192C-10 -206 18 -202 34 -186C16 -190 -8 -190 -30 -192Z", GREEN, 0);
  shape(c, "M-52 -150L-34 -156M-50 -143L-33 -149", null, 5, GOLD);
};
const workCap = (c) => {
  shape(c, "M-46 -152C-48 -200 36 -204 40 -154Q-4 -142 -46 -152Z", GREEN);
  shape(c, "M-46 -154Q-2 -140 44 -156Q74 -152 78 -140Q20 -128 -46 -148Z", INK, 3);
  ring(c, -4, -174, 12, 11, PAPER, 3.4);
  shape(c, "M-10 -170V-176Q-10 -180 -7 -180T-4 -176V-170M-4 -176Q-4 -180 -1 -180T2 -176V-170", null, 2.8);
};
const tie = (c) => {
  shape(c, "M-34 -78L-7 -66L20 -78L24 -64L-7 -58L-38 -64Z", PAPER, 4);
  shape(c, "M-14 -68H0L4 -58L-7 -52L-18 -58Z", GREEN, 4);
};

const cloche = (c, t) => {
  shape(c, "M-50 2Q0 12 50 2L42 12Q0 20 -42 12Z", GRAY);
  const up = wave(t, 0.32, 0, 1) > 0.55 ? cl((wave(t, 0.32, 0, 1) - 0.55) * 5) : 0;
  if (up) {
    shape(c, "M-24 2C-26 -14 24 -16 26 2Z", "#a8683f");
    shape(c, "M-10 -10Q0 -20 12 -10", null, 4, GREEN);
  }
  c.save();
  c.translate(0, -30 * up);
  c.rotate(0.12 * up);
  shape(c, "M-38 0C-38 -44 38 -44 38 0Z");
  ring(c, 0, -36, 5.5, 5, GOLD, 3.6);
  shape(c, "M-24 -10Q-22 -24 -10 -28", null, 3);
  c.restore();
  if (up > 0.6) for (const x of [-14, 4]) shape(c, `M${x} -18q-6 -7 0 -13t0 -12`, null, 3.2, "#8b958f");
};
const scissors = (c, t) => {
  const o = 8 + 16 * Math.abs(Math.sin(t * 5));
  for (const s of [1, -1]) {
    c.save();
    c.rotate((s * o * Math.PI) / 180);
    shape(c, `M-3 0L${s * 2} -52L6 0Z`, PAPER, 4);
    ring(c, s * 9, 14, 10, 12, null, 6, s > 0 ? GREEN : INK);
    c.restore();
  }
  ring(c, 0, -2, 3.4, 3.4, INK, 0);
};
const comb = (c) => {
  shape(c, "M-7 -48H7V14H-7Z", GREEN);
  shape(c, "M7 -42H19M7 -33H19M7 -24H19M7 -15H19M7 -6H19", null, 4);
};
const suitcase = (c) => {
  shape(c, "M-13 -2V-12H13V-2", null, 6);
  shape(c, "M-36 0Q-38 -2 -30 -2H30Q38 -2 37 6V44Q38 52 30 52H-30Q-38 52 -37 44Z", GREEN);
  shape(c, "M-20 -2V52M20 -2V52", null, 4);
  ring(c, 0, 25, 9, 9, PAPER, 3.4);
};
const handbell = (c, t) => {
  c.rotate(0.35 * Math.sin(t * 13) * (Math.sin(t * 2.2) > 0 ? 1 : 0));
  shape(c, "M0 0V-16", null, 7);
  shape(c, "M-20 -18Q-14 -24 -13 -38Q-10 -52 0 -52T13 -38Q14 -24 20 -18Z", GOLD);
  ring(c, 0, -14, 5, 5, INK, 0);
  if (Math.sin(t * 2.2) > 0) shape(c, "M-30 -46L-40 -54M30 -46L40 -54M-32 -32H-44M32 -32H44", null, 4);
};
const pointer = (c) => {
  shape(c, "M0 10L4 -70", null, 6);
  ring(c, 4, -72, 5.5, 5.5, GREEN, 3.4);
};
const book = (c, t) => {
  shape(c, "M0 6Q-22 -6 -44 2V-38Q-22 -46 0 -34Q22 -46 44 -38V2Q22 -6 0 6Z", GREEN);
  shape(c, "M0 0Q-20 -10 -38 -3V-36Q-20 -42 0 -32Q20 -42 38 -36V-3Q20 -10 0 0Z", PAPER, 3.6);
  shape(c, "M0 -32V0M-30 -28Q-18 -32 -8 -26M-30 -18Q-18 -22 -8 -16M30 -28Q18 -32 8 -26M30 -18Q18 -22 8 -16", null, 3);
};
const parcel = (c) => {
  shape(c, "M-54 -34L-46 -44H46L54 -34V30H-54Z", "#d9b98d");
  shape(c, "M-54 -34H54", null, 4);
  shape(c, "M-10 -44H10V30H-10Z", GREEN, 3.6);
};
const board = (c, t) => {
  shape(c, "M-30 -52H30V26H-30Z", GREEN);
  shape(c, "M-23 -42H23V19H-23Z", PAPER, 3.4);
  shape(c, "M-11 -58H11V-46H-11Z", INK, 2);
  const n = Math.floor(t * 1.4) % 4;
  for (let i = 0; i < 3; i++) {
    shape(c, `M-3 ${-30 + i * 17}H16`, null, 3);
    if (i < n) shape(c, `M-17 ${-31 + i * 17}l4 5l7 -9`, null, 4, GREEN);
  }
};
const plane = (c) => {
  shape(c, "M-30 4L34 -20L8 26L-2 10Z");
  shape(c, "M34 -20L-2 10L-6 26L8 26Z", PALE, 4);
};
const lens = (c) => {
  shape(c, "M18 18L42 44", null, 11);
  shape(c, "M20 20L40 42", null, 4, GREEN);
  c.globalAlpha *= 0.55;
  ring(c, 0, 0, 27, 27, "#e8f6ee", 0);
  c.globalAlpha /= 0.55;
  ring(c, 0, 0, 27, 27, null, 7);
  shape(c, "M-15 -8Q-10 -16 -2 -17", null, 4, PAPER);
};
const bubble = (c, green, t) => {
  shape(
    c,
    "M-40 -22Q-40 -36 -26 -36H26Q40 -36 40 -22V-4Q40 10 26 10H-6L-24 26V10H-26Q-40 10 -40 -4Z",
    green ? GREEN : PAPER,
  );
  if (green) shape(c, "M-20 -13l9 9l18 -17", null, 6, PAPER);
  else for (let i = 0; i < 3; i++) ring(c, -18 + i * 18, -13 - 4 * Math.max(0, Math.sin(t * 7 - i)), 4.6, 4.6, INK, 0);
};
const card = (c, t) => {
  shape(c, "M-46 -34H46V34H-46Z");
  shape(c, "M-46 -34H46V-22H-46Z", GREEN, 4);
  const n = Math.floor((t * 1.1) % 7);
  for (let i = 0; i < 6; i++) {
    const x = -28 + (i % 3) * 28,
      y = -7 + Math.floor(i / 3) * 24;
    ring(c, x, y, 9, 9, i < n ? GREEN : PAPER, 3.4);
    if (i < n) shape(c, `M${x - 4} ${y}l3 3l6 -7`, null, 3, PAPER);
  }
};
const stamp = (c) => {
  shape(c, "M-5 -4V-18Q-12 -34 0 -36T5 -18V-4Z", GOLD);
  shape(c, "M-16 -4H16V8H-16Z", INK, 3);
};
const phone = (c, t) => {
  shape(c, "M-19 -38Q-19 -44 -13 -44H13Q19 -44 19 -38V30Q19 36 13 36H-13Q-19 36 -19 30Z", INK, 3);
  shape(c, "M-13 -36H13V26H-13Z", PALE, 0);
  ring(c, 0, -12, 8, 8, GREEN, 3);
  shape(c, "M-13 16L-4 4L4 12L9 6L13 14V26H-13Z", GREEN, 0);
};
const pencil = (c) => {
  shape(c, "M-6 -10L0 6L6 -10V-54H-6Z", GOLD);
  shape(c, "M-6 -10L0 6L6 -10Z", PAPER, 3.6);
  shape(c, "M-6 -54H6V-62H-6Z", GREEN, 3.6);
};
const reply = (c, t) => {
  shape(c, "M-46 -30Q-46 -38 -38 -38H38Q46 -38 46 -30V18Q46 26 38 26H12L0 38V26H-38Q-46 26 -46 18Z");
  const u = (t % 4) / 2.4;
  [
    [-34, -22, 62],
    [-34, -7, 66],
    [-34, 8, 40],
  ].forEach(([x, y, w], i) => {
    const v = cl(u * 3 - i);
    if (v > 0) shape(c, `M${x} ${y}h${Math.round(w * v)}`, null, 4.4, i ? "#8b958f" : GREEN);
  });
};
const palette = (c) => {
  shape(c, "M-46 0C-50 -34 -10 -46 20 -36C50 -26 50 6 26 10C12 12 18 24 4 26C-20 28 -44 20 -46 0Z");
  [
    [-26, -8, GREEN],
    [-8, -24, GOLD],
    [16, -22, RED],
    [-20, 11, INK],
  ].forEach(([x, y, f]) => ring(c, x, y, 7.5, 6.5, f, 3));
};
const brush = (c) => {
  shape(c, "M0 14V-34", null, 7);
  shape(c, "M-7 -34H7L9 -50Q2 -56 -2 -70Q-12 -56 -7 -34Z", GREEN);
};

/** 体の向き（正面か）を見て、手に持つ物を出す */
const inHand = (c, h, rot, s, f) => at(c, h[0], h[1], rot, s, f);
const horn = (c) => {
  shape(c, "M-8 -10L34 -30V30L-8 10Z");
  ring(c, 34, 0, 9, 30, PALE);
  shape(c, "M-22 -11H-8V11H-22Z", GREEN);
  shape(c, "M-2 12Q-2 28 8 28T16 18", null, 5);
};
const chat = (c, i) => {
  shape(
    c,
    "M-34 -20Q-34 -30 -24 -30H24Q34 -30 34 -20V0Q34 10 24 10H-6L-20 22V10H-24Q-34 10 -34 0Z",
    i % 3 === 1 ? PALE : PAPER,
    4.2,
  );
  shape(c, i % 2 ? "M-20 -16H20M-20 -4H6" : "M-20 -16H12M-20 -4H20", null, 3.6, "#8b958f");
  ring(c, 34, -30, 10, 10, RED, 3.4);
};
const drop = (c) => shape(c, "M0 -14Q12 4 6 11T-6 11T0 -14Z", "#bfe3f5", 3.6);
const ghost = (c) => {
  ring(c, 0, -14, 17, 18, GRAY);
  shape(c, "M-32 32Q-30 6 0 6T32 32Z", GRAY);
  shape(c, "M-6 -20Q-5 -28 2 -27T6 -17Q0 -13 0 -9", null, 4.4, PAPER);
  ring(c, 0, -3, 2.8, 2.8, PAPER, 0);
};
const Q = (c, col) => {
  shape(c, "M-12 -14Q-10 -30 4 -28T14 -10Q2 -4 1 6", null, 13, INK);
  shape(c, "M-12 -14Q-10 -30 4 -28T14 -10Q2 -4 1 6", null, 6, col);
  ring(c, 1, 20, 5, 5, col, 4);
};
export const ACTS = {
  // 配信が続かず、メガホンを下ろしてしょんぼり
  stop: {
    pose: (t) => ({
      armRight: 30 + 3 * Math.sin(t * 2),
      armLeft: 12,
      smile: -0.6,
      open: 0,
      tilt: 5 + 1.5 * Math.sin(t * 1.4),
      lookX: -0.3,
    }),
    hold: (c, r, t, k) => {
      inHand(c, r.R, 52, k * 1.1, () => horn(c));
      const h = r.on(-10, -186);
      for (let i = 0; i < 3; i++) {
        const u = cl(t * 1.6 - 0.4 - i * 0.45);
        at(c, h[0] - 46 + i * 46, h[1] - 32, 0, k * pop(u), () => {
          shape(c, "M-15 -11H15V11H-15Z", i < 2 ? PAPER : PALE, 4);
          shape(c, "M-15 -11L0 2L15 -11", null, 3.6);
        });
      }
      const v = cl(t * 1.6 - 2);
      if (v > 0)
        at(c, h[0] + 96, h[1] - 32, 0, k, () => {
          for (let i = 0; i < 3; i++) ring(c, -12 + i * 14, 0, 3.6, 3.6, "#8b958f", 0);
        });
    },
  },
  // 返事が追いつかない。吹き出しがどんどん積もる
  busy: {
    pose: (t) => ({
      armRight: 118 + 26 * Math.sin(t * 11),
      armLeft: 118 - 26 * Math.sin(t * 11),
      smile: -0.5,
      open: 0.35 + 0.2 * Math.sin(t * 9),
      wide: 1,
      lookX: Math.sin(t * 5),
      tilt: 4 * Math.sin(t * 9),
    }),
    hold: (c, r, t, k) => {
      const h = r.on(0, -186),
        P = [
          [-118, 34, -8],
          [116, 30, 7],
          [-62, -28, -5],
          [62, -32, 6],
          [0, -74, 2],
          [-128, -40, 5],
          [128, -46, -6],
          [-66, -100, -4],
          [70, -104, 5],
        ];
      const u = t % 5.2;
      P.forEach(([x, y, a], i) => {
        const v = pop((u - i * 0.36) / 0.3),
          f = 1 - cl((u - 4.8) / 0.4);
        at(c, h[0] + x, h[1] + y + 2 * Math.sin(t * 14 + i), a + 2 * Math.sin(t * 12 + i * 2), k * v * f, () =>
          chat(c, i),
        );
      });
      for (const i of [0, 1]) {
        const v = (t * 1.3 + i * 0.5) % 1,
          s = r.on(i ? 60 : -66, -140);
        at(c, s[0] + (i ? 26 : -26) * v, s[1] - 10 + 60 * v * v, i ? -20 : 20, 0.9 * (1 - v * 0.4), () => drop(c));
      }
    },
  },
  // 友だちは、もうそこにいる。足りなかった一本の紐を、高くかかげる
  find: {
    pose: (t) => {
      const u = t > 0.9;
      return {
        armLeft: u ? 108 + 4 * Math.sin(t * 3) : 30,
        armRight: u ? 146 + 5 * Math.sin(t * 4) : 26,
        smile: u ? 1 : 0.2,
        open: u ? 0.5 : 0,
        happy: u && t < 2 ? 1 : 0,
        lookX: u ? 0.4 : -0.6,
        tilt: u ? 3 * Math.sin(t * 2) : -5,
      };
    },
    hold: (c, r, t, k) => {
      const h = r.on(0, -186);
      [
        [-128, 26],
        [-74, -34],
        [-6, -64],
      ].forEach(([x, y], i) =>
        at(c, h[0] + x, h[1] + y + 4 * Math.sin(t * 2.4 + i * 1.3), 0, k * 0.98 * pop(t * 2.2 - i * 0.45), () => {
          const j = t > 0.9;
          shape(c, "M-27 34Q-26 8 0 8T27 34Z", j ? (i === 1 ? GREEN : PALE) : GRAY);
          ring(c, 0, -10, 19, 19, PAPER);
          for (const s of [-7, 7]) ring(c, s, -12, 2.6, 2.6, INK, 0);
          shape(c, j ? "M-7 -5Q0 3 7 -5" : "M-5 -2H5", null, 3.6);
        }),
      );
      const u = cl((t - 0.9) / 0.35);
      if (!u) return;
      const [x, y] = r.R,
        w = 6 * Math.sin(t * 4),
        z = pop(u);
      for (const [q, col] of [
        [16, INK],
        [8, GREEN],
      ]) {
        c.strokeStyle = col;
        c.lineWidth = q * k;
        c.lineCap = c.lineJoin = "round";
        c.beginPath();
        c.moveTo(x + 40 * z + w, y + 118 * z);
        c.quadraticCurveTo(x + 62 + w, y + 40, x + 6, y);
        c.quadraticCurveTo(x - 26, y - 30 * z, x, y - 56 * z);
        c.quadraticCurveTo(x + 30, y - 78 * z, x + 40, y - 40 * z);
        c.quadraticCurveTo(x + 40, y - 14, x + 4, y);
        c.stroke();
      }
      for (let i = 0; i < 5; i++) {
        const a = -2.5 + i * 0.5,
          q = 78 + 5 * Math.sin(t * 7);
        shape(
          c,
          `M${x + 14 + Math.cos(a) * q} ${y - 34 + Math.sin(a) * q}L${x + 14 + Math.cos(a) * (q + 20 * z)} ${y - 34 + Math.sin(a) * (q + 20 * z)}`,
          null,
          5.5,
          GOLD,
        );
      }
    },
  },
  // 緑の紐を投げて、右のスマホに結ぶ。結ぶと合図が流れて、吹き出しが出る
  connect: {
    pose: (t) => {
      const d = t > 1.6,
        pull = d ? Math.exp(-(t - 1.6) * 2) : 0;
      return t < 1.15
        ? { armLeft: 58, armRight: 60 + 6 * Math.sin(t * 6), smile: 0.6, lookX: 0.8, tilt: -4 }
        : {
            armLeft: d ? 62 : 30,
            armRight: d ? 98 + 3 * Math.sin(t * 3) : 150,
            smile: 1,
            open: d ? 0.45 : 0.6,
            happy: d && t < 3 ? 1 : 0,
            lookX: 0.8,
            tilt: d ? -7 * pull + 2 * Math.sin(t * 2.4) : 7,
          };
    },
    hold: (c, r, t, k) => {
      const E = [146, -258],
        u = cl((t - 1.15) / 0.45),
        d = t > 1.6,
        H = r.R,
        L = r.L;
      const cord = (f) => {
        for (const [w, col] of [
          [15, INK],
          [7.5, GREEN],
        ]) {
          c.beginPath();
          f();
          c.strokeStyle = col;
          c.lineWidth = w * k;
          c.lineCap = c.lineJoin = "round";
          c.stroke();
        }
      };
      const x = u ? H[0] + (E[0] - H[0]) * u : H[0] + 16,
        y = u ? H[1] + (E[1] - H[1]) * u - 70 * Math.sin(u * 3.14) : H[1] + 58 + 5 * Math.sin(t * 5),
        sag = d ? 16 * Math.exp(-(t - 1.6) * 3) * Math.cos((t - 1.6) * 16) + 9 : 26;
      const m = r.on(4, -26);
      cord(() => {
        c.moveTo(L[0] - 14, L[1] + 46);
        c.quadraticCurveTo(L[0] - 16, L[1] + 14, L[0], L[1]);
        c.quadraticCurveTo(m[0], m[1] + 34, H[0], H[1]);
        if (u) c.quadraticCurveTo((H[0] + x) / 2, (H[1] + y) / 2 + sag, x, y);
        else c.quadraticCurveTo(H[0] + 26, H[1] + 16, x, y);
      });
      if (!d) return;
      const z = pop((t - 1.6) / 0.35);
      at(c, E[0], E[1], -8, z * 1.25, () => {
        for (const [w, col] of [
          [14, INK],
          [7, GREEN],
        ]) {
          c.strokeStyle = col;
          c.lineWidth = w;
          c.stroke(
            P2("M0 0C-10 -22 -34 -24 -32 -6S-10 6 0 0C10 -24 36 -22 32 -4S10 6 0 0M0 0Q-6 14 -18 24M0 0Q8 14 20 22"),
          );
        }
        ring(c, 0, 0, 7, 7, GREEN, 4);
      });
      for (let i = 0; i < 2; i++) {
        const v = (t * 0.9 + i * 0.5) % 1,
          q = 1 - v;
        ring(
          c,
          q * q * H[0] + (2 * q * v * (H[0] + E[0])) / 2 + v * v * E[0],
          q * q * H[1] + 2 * q * v * ((H[1] + E[1]) / 2 + sag) + v * v * E[1],
          6,
          6,
          PAPER,
          3.6,
        );
      }
      const b = cl((t - 1.6) / 0.6);
      if (b < 1)
        for (let i = 0; i < 8; i++) {
          const a = i * 0.785;
          at(c, E[0] + Math.cos(a) * 66 * b, E[1] + Math.sin(a) * 66 * b, i * 40, 1 - b * b, () =>
            shape(c, STAR, i % 2 ? GOLD : GREEN, 4),
          );
        }
      [
        [0.5, 74, -318, 0],
        [1.4, 196, -346, 1],
        [2.3, 22, -262, 2],
      ].forEach(([dl, bx, by, n]) => {
        const w = (t - 1.6 - dl) % 4.2;
        if (t - 1.6 < dl || w > 3) return;
        const s = pop(w / 0.3) * (1 - cl((w - 2.7) / 0.3));
        at(c, bx, by - 6 * w, n === 1 ? 5 : -5, s * 0.8, () =>
          n === 2 ? shape(c, HEART, RED, 5) : bubble(c, n === 1, t),
        );
      });
    },
  },
  // あの人、だれだっけ
  who: {
    pose: (t) => ({
      armRight: 146 + 5 * Math.sin(t * 9),
      armLeft: 20,
      smile: -0.25,
      open: 0,
      lookX: 0.7,
      tilt: -8 + 2.5 * Math.sin(t * 1.7),
    }),
    hold: (c, r, t, k) => {
      const h = r.on(0, -186);
      [
        [62, 0, 7],
        [84, -22, 11],
      ].forEach(([x, y, q], i) => {
        const v = pop(t * 3 - i * 0.6);
        if (v > 0.01) ring(c, h[0] + x, h[1] + y, q * v, q * v);
      });
      at(c, h[0] + 134, h[1] - 66, 0, k * pop(t * 2.4 - 0.9) * 1.15, () => {
        shape(
          c,
          "M-44 34C-70 34 -76 2 -54 -8C-58 -38 -22 -52 -6 -38C10 -58 48 -48 46 -20C72 -14 70 30 42 34Q0 44 -44 34Z",
        );
        c.save();
        c.translate(0, 2);
        ghost(c);
        c.restore();
      });
      [
        [-70, -6, GREEN, 0],
        [-116, 34, GOLD, 0.35],
      ].forEach(([x, y, f, d]) =>
        at(
          c,
          h[0] + x,
          h[1] + y + 5 * Math.sin(t * 3 + d * 9),
          10 * Math.sin(t * 2.4 + d * 8),
          k * pop(t * 2.4 - 1.6 - d) * 1.05,
          () => Q(c, f),
        ),
      );
    },
  },
  restaurant: {
    hat: chefHat,
    pose: (t) => ({
      armRight: 108 + 4 * Math.sin(t * 2),
      armLeft: 26,
      smile: 1,
      open: wave(t, 0.32, 0, 1) > 0.6 ? 0.45 : 0,
    }),
    hold: (c, r, t, k) => inHand(c, [r.R[0] + 14, r.R[1] - 10], 0, k * 1.05, () => cloche(c, t)),
  },
  salon: {
    hat: hair,
    pose: (t) => ({ armRight: 118 + 7 * Math.sin(t * 5), armLeft: 112, smile: 0.9 }),
    hold: (c, r, t, k) => {
      inHand(c, r.R, 24, k * 1.1, () => scissors(c, t));
      inHand(c, r.L, -20, k * 1.1, () => comb(c));
    },
  },
  hotel: {
    hat: bellCap,
    pose: (t) => ({ armRight: 22, armLeft: 126, smile: 1, open: 0.25, tilt: 3 * Math.sin(t * 1.6) }),
    hold: (c, r, t, k) => {
      inHand(c, [r.R[0] + 4, r.R[1] + 8], 0, k, () => suitcase(c));
      inHand(c, r.L, -8, k * 1.05, () => handbell(c, t));
    },
  },
  lesson: {
    hat: gradCap,
    top: tassel,
    pose: (t) => ({
      armRight: 122 + 14 * Math.sin(t * 2.6),
      armLeft: 74,
      smile: 0.9,
      open: 0.25 + 0.25 * Math.max(0, Math.sin(t * 6)),
    }),
    hold: (c, r, t, k) => {
      inHand(c, r.R, 26, k * 1.1, () => pointer(c));
      inHand(c, [r.L[0] - 8, r.L[1] + 4], -5, k, () => book(c, t));
    },
  },
  consult: {
    hat: tie,
    pose: (t) => ({ armRight: 66, armLeft: 96, smile: 0.8, tilt: 3 * Math.sin(t * 2.4) }),
    hold: (c, r, t, k) => {
      inHand(c, r.L, -6, k * 1.05, () => board(c, t));
      inHand(c, [r.R[0], r.R[1]], -34, k, () => pencil(c));
    },
  },
  ec: {
    hat: workCap,
    pose: (t) => ({ armRight: 58, armLeft: 58, smile: 1, tilt: 2.5 * Math.sin(t * 3) }),
    hold: (c, r, t, k) => {
      const m = r.on(-4, -40);
      inHand(c, [m[0], m[1] + 3 * Math.sin(t * 6)], 0, k * 1.15, () => parcel(c));
    },
  },
  send: {
    pose: (t) => {
      const u = t % 1.5;
      return {
        armRight: u < 0.35 ? 150 : 84,
        armLeft: 40,
        smile: 1,
        open: u < 0.7 ? 0.5 : 0.1,
        tilt: u < 0.35 ? -7 : 4,
      };
    },
    hold: (c, r, t, k) => {
      const u = t % 1.5;
      if (u < 0.35) inHand(c, r.R, 0, k, () => plane(c));
      else {
        const v = (u - 0.35) / 1.15,
          x = r.R[0] + 20 + 110 * v,
          y = r.R[1] - 20 - 90 * Math.sin(v * 2.1);
        shape(
          c,
          `M${Math.round(r.R[0] + 6)} ${Math.round(r.R[1])}Q${Math.round((r.R[0] + x) / 2)} ${Math.round(y - 6)} ${Math.round(x - 34)} ${Math.round(y + 8)}`,
          null,
          3,
          "#8b958f",
        );
        at(c, x, y, -14 + 30 * v, k * (1 - 0.35 * v), () => plane(c));
      }
    },
  },
  know: {
    pose: (t) => ({
      armRight: 140,
      armLeft: 26,
      smile: 0.7,
      lookX: 0.5 * Math.sin(t * 1.4),
      tilt: 6 + 3 * Math.sin(t * 1.4),
      wide: 0.8,
    }),
    hold: (c, r, t, k) => {
      const e = r.on(62, -122);
      at(c, e[0] + 6 * Math.sin(t * 1.4), e[1], 0, k * 1.35, () => lens(c));
    },
  },
  talk: {
    pose: (t) => ({
      armRight: 92 + 16 * Math.sin(t * 5),
      armLeft: 92 - 16 * Math.sin(t * 5),
      smile: 0.9,
      open: 0.2 + 0.55 * Math.abs(Math.sin(t * 7)),
    }),
    hold: (c, r, t, k) => {
      const u = t % 3.2,
        h = r.on(0, -186);
      at(c, h[0] - 104, h[1] + 8, -4, k * pop(u / 0.3) * 0.95, () => bubble(c, false, t));
      at(c, h[0] + 104, h[1] - 6, 4, k * pop((u - 1.1) / 0.3) * 0.95, () => {
        c.save();
        c.scale(-1, 1);
        shape(c, "M0 0", null, 0);
        c.restore();
        bubble(c, true, t);
      });
    },
  },
  bond: {
    pose: (t) => {
      const u = (t * 1.1) % 1;
      return { armLeft: 82, armRight: u < 0.5 ? 118 : 76, smile: 1, open: 0.3 };
    },
    hold: (c, r, t, k) => {
      const u = (t * 1.1) % 1,
        m = r.on(20, -48);
      inHand(c, m, -4, k * 1.25, () => card(c, t));
      at(c, r.R[0] - 14 * (u > 0.5), r.R[1] + 4, 0, k * 1.15, () => stamp(c));
    },
  },
  post: {
    pose: (t) => ({ armRight: 116, armLeft: 118, smile: 1, open: t % 2 < 0.4 ? 0.6 : 0.15, tilt: 4 * Math.sin(t * 2) }),
    hold: (c, r, t, k) => {
      const u = t % 2,
        m = [r.R[0] + 4, r.R[1] - 14];
      inHand(c, m, 8, k * 1.2, () => phone(c, t));
      if (u < 0.28) {
        c.save();
        c.globalAlpha *= 1 - u / 0.28;
        at(c, m[0] - 6, m[1] - 52, 0, 1 + u * 3, () => shape(c, "M0 -26L6 -7L26 0L6 7L0 26L-6 7L-26 0L-6 -7Z", GOLD));
        c.restore();
      }
      [
        [0.35, -40, RED],
        [0.75, 6, GREEN],
      ].forEach(([d, x, f]) => {
        const v = (u - d) / 1.2;
        if (v > 0 && v < 1) {
          c.save();
          c.globalAlpha *= 1 - v * v;
          at(c, m[0] + x + 8 * Math.sin(v * 8), m[1] - 50 - 60 * v, 0, 0.9, () => shape(c, HEART, f, 4));
          c.restore();
        }
      });
    },
  },
  review: {
    pose: (t) => {
      const w = t % 4 < 2.4;
      return {
        armLeft: 72,
        armRight: w ? 74 + 9 * Math.sin(t * 16) : 128,
        smile: 1,
        open: w ? 0 : 0.55,
        lookX: w ? 0.3 : 0,
        happy: w ? 0 : 1,
      };
    },
    hold: (c, r, t, k) => {
      const h = r.on(-7, -186),
        u = t % 4;
      for (let i = 0; i < 5; i++) {
        const x = (i - 2) * 40;
        at(
          c,
          h[0] + x,
          h[1] - 34 + Math.abs(i - 2) * 9 - 5 * Math.abs(Math.sin(t * 4 - i * 0.6)),
          (i - 2) * 9,
          k * pop((u - 0.25 * i) / 0.25) * 1.3,
          () => shape(c, STAR, GOLD, 4),
        );
      }
      const m = r.on(26, -44);
      at(c, m[0], m[1], -3, k * 1.2, () => reply(c, t));
      at(c, r.R[0] - 6, r.R[1] - 2, 28, k * 1.05, () => pencil(c));
    },
  },
  make: {
    pose: (t) => ({
      armLeft: 70,
      armRight: 112 + 26 * Math.sin(t * 3.2),
      smile: 0.9,
      lookX: 0.4,
      tilt: 4 * Math.sin(t * 1.6),
    }),
    hold: (c, r, t, k) => {
      const e = r.on(108, -150),
        u = cl((t % 4) / 2.6);
      if (u > 0.02) {
        c.save();
        c.translate(e[0] + 34, e[1] - 26);
        c.scale(k, k);
        [
          [GREEN, 0],
          [GOLD, 1],
          [RED, 2],
        ].forEach(([f, i]) => {
          const v = cl(u * 3 - i);
          if (v > 0)
            (shape(
              c,
              `M${-34 + i * 4} ${-14 + i * 20}q${Math.round(18 * v)} ${-16} ${Math.round(38 * v)} 0t${Math.round(34 * v)} -4`,
              null,
              13,
              INK,
            ),
              shape(
                c,
                `M${-34 + i * 4} ${-14 + i * 20}q${Math.round(18 * v)} ${-16} ${Math.round(38 * v)} 0t${Math.round(34 * v)} -4`,
                null,
                7,
                f,
              ));
        });
        c.restore();
      }
      inHand(c, [r.L[0] - 6, r.L[1]], 0, k * 1.1, () => palette(c));
      inHand(c, r.R, 30, k * 1.05, () => brush(c));
    },
  },
};
export function makeActor() {
  let name = null,
    k = 0,
    t0 = 0,
    now = 0;
  return {
    /** 次の演技へ。替わる時は、いったん小さくしてから新しい物をぽんと出す */
    step(dt, clock, want) {
      if (want !== name) {
        k -= dt * 9;
        if (k <= 0) {
          k = 0;
          name = want;
          t0 = clock;
        }
      } else if (name) k = Math.min(1, k + dt * 4.2);
      now = clock - t0;
    },
    pose: () => (name ? ACTS[name].pose(now) : null),
    paint(c, p) {
      if (!name || k <= 0) return;
      const A = ACTS[name],
        r = rig(p),
        s = pop(k),
        back = r.cy < -0.2;
      if (A.hat)
        r.body(c, () => {
          c.translate(leanAt(-150, r.cy) + 5, -150);
          c.scale(s, s);
          c.translate(1, 150 + (1 - k) * -40);
          if (back && A.hat === tie) return;
          A.hat(c, now);
          A.top?.(c, now);
        });
      if (!back && p.tuck < 0.25) A.hold(c, r, now, s);
    },
  };
}

export const PARTS = {
  chefHat,
  bellCap,
  gradCap,
  tassel,
  hair,
  workCap,
  tie,
  scissors,
  comb,
  book,
  pointer,
  parcel,
  reply,
  lens,
  palette,
  cloche,
  handbell,
  plane,
  card,
  stamp,
  phone,
  bubble,
  board,
  pencil,
  shape,
  ring,
  at,
  pop,
  cl,
  STAR,
  HEART,
};
export { rig };
