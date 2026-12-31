// 3Dをやめて、文を上から並べる表示へ切りかえる。動きを減らす設定・3Dが使えない端末・3Dが途中で止まった時に使う。
// 切りかえたことは "plain" で知らせる（受け取るのは public/assets/nav.js）。
export function showPlain() {
  const { body } = document;
  if (body.classList.contains("nogl")) return;
  const parts = [...document.querySelectorAll(".copy"), document.getElementById("say")];
  const below = document.getElementById("below");
  const top = below.getBoundingClientRect().top;
  const seen = parts.find((part) => part.style.visibility === "visible");
  // 並べかえる間だけ、ブラウザの自動の位置合わせを止める。戻るボタンで復元された場所がずれるため
  const root = document.documentElement.style;
  root.overflowAnchor = "none";
  requestAnimationFrame(() => requestAnimationFrame(() => root.removeProperty("overflow-anchor")));
  body.classList.add("nogl");
  document.getElementById("loading").hidden = true;
  // 3Dが場面ごとに付けた、位置と濃さを消す
  parts.forEach((part) => ["visibility", "opacity", "transform"].forEach((name) => part.style.removeProperty(name)));
  // 旅の長さが無くなっても、読んでいた所を見せ続ける
  if (top < innerHeight / 2) scrollBy({ top: below.getBoundingClientRect().top - top, behavior: "instant" });
  else if (seen && seen !== parts[0]) seen.scrollIntoView({ behavior: "instant" });
  document.dispatchEvent(new CustomEvent("plain"));
}
