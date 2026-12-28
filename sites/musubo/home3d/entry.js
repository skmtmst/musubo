import glb from "./musubon.glb";
// 見出しを1文字ずつ立ち上げる
document.querySelectorAll(".copy").forEach((sec) => {
  const h = sec.querySelector("h1,h2"), lines = sec.dataset.h.split("|"); let n = 0;
  h.textContent = ""; // スクリプトなしでも読めるよう、文はHTMLに入れてある。動かすときだけ1文字ずつに分ける
  h.setAttribute("aria-label", lines.join(""));
  lines.forEach((line) => {
    const ln = document.createElement("span"); ln.className = "ln"; ln.setAttribute("aria-hidden", "true"); h.appendChild(ln);
    [...line].forEach((ch) => { const s = document.createElement("span"); s.className = "ch"; s.textContent = ch; s.style.transitionDelay = `${0.1 + n * 0.035}s`; ln.appendChild(s); n++; });
  });
});
// ニュース：行を押すと、中身が窓で開く
(() => {
  const dlg = document.getElementById("news-dialog");
  if (!dlg || !dlg.showModal) return; // 古い端末では、行の下にそのまま開く
  const $ = (id) => document.getElementById(id);
  const close = () => { dlg.close(); };
  document.querySelectorAll(".news-row").forEach((row) => row.addEventListener("click", (ev) => {
    const art = $(row.dataset.news); if (!art) return;
    ev.preventDefault();
    $("nd-date").textContent = art.dataset.date; $("nd-cat").textContent = art.dataset.cat;
    $("nd-title").textContent = art.querySelector("h3").textContent;
    const box = $("nd-text"); box.textContent = "";
    art.querySelectorAll("p").forEach((p) => box.appendChild(p.cloneNode(true)));
    document.documentElement.classList.add("modal"); dlg.showModal(); dlg.querySelector(".nd-body").scrollTop = 0;
  }));
  dlg.querySelector(".nd-x").addEventListener("click", close);
  dlg.addEventListener("click", (ev) => { if (ev.target === dlg) close(); }); // 外側を押しても閉じる
  dlg.addEventListener("close", () => document.documentElement.classList.remove("modal"));
})();
// 動きを減らす設定の端末では、3Dを止めて文だけを並べる
if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
  document.body.classList.add("nogl"); document.getElementById("loading").hidden = true;
} else {
  window.__GLB = glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength);
  import("./app.js");
}
